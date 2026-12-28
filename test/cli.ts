import fs from 'node:fs'
import path from 'node:path'
import yaml from 'js-yaml'
import { test, type Test } from '@substrate-system/tapzero'
import { makeTempRepo, validConfig, type TempRepo } from './helpers/repo.js'
import {
    installFakeHarness,
    type FakeHarness,
    type FakeResponse
} from './helpers/fake-harness.js'
import { runCli, type RunResult } from './helpers/run-cli.js'
import { parseJsonc, validateConfig } from '../src/config.js'

interface Ctx {
    repo:TempRepo;
    fake:FakeHarness;
}

const CLAUDE_CONFIG = validConfig({
    reviewer: { harness: 'claude', model: 'fake-reviewer' },
    verifier: { harness: 'claude', model: 'fake-verifier' }
})

async function withRepo (fn:(ctx:Ctx) => Promise<void>):Promise<void> {
    const repo = makeTempRepo()
    const fake = installFakeHarness()
    try {
        await fn({ repo, fake })
    } finally {
        repo.cleanup()
        fake.cleanup()
    }
}

/**
 * Answers, one per prompt. A harness is chosen by its 1-based position
 * in the list (claude, codex, pi).
 */
function init (
    ctx:Ctx,
    answers:string[],
    args:string[] = []
):Promise<RunResult> {
    return runCli(['init', ...args], {
        cwd: ctx.repo.dir,
        path: ctx.fake.path,
        env: ctx.fake.env,
        input: answers.map(a => a + '\n').join('')
    })
}

function run (ctx:Ctx, args:string[] = []):Promise<RunResult> {
    return runCli(args, {
        cwd: ctx.repo.dir,
        path: ctx.fake.path,
        env: ctx.fake.env
    })
}

function readConfig (ctx:Ctx):Record<string, unknown> {
    const text = fs.readFileSync(
        path.join(ctx.repo.dir, '.adversary.jsonc'),
        'utf8'
    )
    return parseJsonc(text) as Record<string, unknown>
}

test('init writes a config with the chosen roles and budget', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, [
            '1', 'rev-model', '',
            '2', 'ver-model', '',
            'n',
            '5'
        ])
        t.equal(res.code, 0, 'exits 0')
        t.ok(ctx.repo.exists('.adversary.jsonc'), 'config written')

        const raw = readConfig(ctx)
        const config = validateConfig(raw)
        t.deepEqual(config.reviewer, { harness: 'claude', model: 'rev-model' },
            'reviewer')
        t.deepEqual(config.verifier, { harness: 'codex', model: 'ver-model' },
            'verifier')
        t.equal(config.budget, 5, 'budget')
    })
})

test('init writes an effort line as effort on the role', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, [
            '1', 'rev-model', 'high',
            '2', 'ver-model', 'ultra',
            'n',
            '5'
        ])
        t.equal(res.code, 0, 'exits 0')
        const config = validateConfig(readConfig(ctx))
        t.deepEqual(config.reviewer,
            { harness: 'claude', model: 'rev-model', effort: 'high' },
            'reviewer effort')
        t.deepEqual(config.verifier,
            { harness: 'codex', model: 'ver-model', effort: 'ultra' },
            'verifier effort')
    })
})

test('piped init with codex never runs codex', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, [
            '2', 'rev-model', 'high',
            '2', 'ver-model', '',
            'y',
            '2', 'rep-model', 'low',
            '3'
        ])
        t.equal(res.code, 0, 'exits 0')
        t.deepEqual(ctx.fake.calls(), [], 'no call to the fake codex')
        const config = validateConfig(readConfig(ctx))
        t.deepEqual(config.reviewer,
            { harness: 'codex', model: 'rev-model', effort: 'high' },
            'reviewer')
        t.deepEqual(config.verifier, { harness: 'codex', model: 'ver-model' },
            'verifier')
        t.deepEqual(config.reporter,
            { harness: 'codex', model: 'rep-model', effort: 'low' },
            'reporter')
    })
})

test('init with an empty effort line writes no effort key', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, ['1', 'a', '', '2', 'b', '', 'n', '3'])
        t.equal(res.code, 0, 'exits 0')
        const raw = readConfig(ctx)
        for (const role of ['reviewer', 'verifier']) {
            t.ok(!('effort' in (raw[role] as object)), `no ${role} effort`)
        }
    })
})

test('init with an effort outside the harness set exits 1, writes nothing',
    async t => {
        // 'ultra' is a codex level, not a claude one; 'off' is pi only
        for (const answers of [
            ['1', 'a', 'ultra', '2', 'b', '', 'n', '3'],
            ['1', 'a', '', '2', 'b', 'off', 'n', '3'],
            ['1', 'a', '', '2', 'b', '', 'y', '3', 'c', 'bogus', '3'],
        ]) {
            await withRepo(async ctx => {
                const res = await init(ctx, answers)
                t.equal(res.code, 1, 'exits 1')
                t.equal(res.stdout, '', 'stdout is empty')
                t.ok(!ctx.repo.exists('.adversary.jsonc'), 'no config')
            })
        }
    })

test('init writes a separate reporter its own effort', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, ['1', 'a', '', '2', 'b', 'low', 'y',
            '3', 'c', 'minimal', '3'])
        t.equal(res.code, 0, 'exits 0')
        const raw = readConfig(ctx)
        t.deepEqual(raw.reporter,
            { harness: 'pi', model: 'c', effort: 'minimal' }, 'reporter')
        t.deepEqual(raw.verifier,
            { harness: 'codex', model: 'b', effort: 'low' }, 'verifier')
    })
})

test('a config written by init runs a session', async t => {
    await withRepo(async ctx => {
        // budget 1: the canned reports are only valid in iteration 1
        const res = await init(ctx, ['1', 'rev-model', 'high',
            '1', 'ver-model', '', 'n', '1'])
        t.equal(res.code, 0, 'init exits 0')
        makeChanges(ctx.repo)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const session = await run(ctx)
        t.equal(session.code, 0, 'the written config passes preflight')
    })
})

test('init with no separate reporter writes no reporter key', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, ['1', 'a', '', '2', 'b', '', 'n', '3'])
        t.equal(res.code, 0, 'exits 0')
        t.ok(!('reporter' in readConfig(ctx)), 'no reporter key')
    })
})

test('init with a separate reporter writes it', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, ['1', 'a', '', '2', 'b', '', 'y',
            '3', 'c', '', '3'])
        t.equal(res.code, 0, 'exits 0')
        t.deepEqual(readConfig(ctx).reporter, { harness: 'pi', model: 'c' },
            'reporter')
    })
})

test('init warns on stderr when reviewer and verifier share a model',
    async t => {
        await withRepo(async ctx => {
            const res = await init(ctx, ['1', 'same', '', '2', 'same', '',
                'n', '3'])
            t.equal(res.code, 0, 'exits 0')
            t.ok(ctx.repo.exists('.adversary.jsonc'), 'config written')
            t.ok(res.stderr.trim().length > 0, 'stderr has a warning')
            t.equal(res.stdout, '', 'stdout is empty')
        })
    })

test('init with different models prints nothing on stderr', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, ['1', 'a', '', '2', 'b', '', 'n', '3'])
        t.equal(res.code, 0, 'exits 0')
        t.equal(res.stderr, '', 'stderr is empty')
    })
})

const EXISTING = '// keep me\n{ "reviewer": 1 }\n'

test('init with an existing config exits non-zero, file unchanged',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig(EXISTING)
            const res = await init(ctx, ['1', 'a', '', '2', 'b', '', 'n', '3'])
            t.ok(res.code !== 0 && res.code !== null, 'exits non-zero')
            t.equal(res.stdout, '', 'stdout is empty')
            const text = fs.readFileSync(
                path.join(ctx.repo.dir, '.adversary.jsonc'),
                'utf8'
            )
            t.equal(text, EXISTING, 'file unchanged')
        })
    })

test('init --force replaces an existing config', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig(EXISTING)
        const res = await init(ctx, ['3', 'a', '', '1', 'b', '', 'n', '4'],
            ['--force'])
        t.equal(res.code, 0, 'exits 0')
        const config = validateConfig(readConfig(ctx))
        t.deepEqual(config.reviewer, { harness: 'pi', model: 'a' }, 'reviewer')
        t.equal(config.budget, 4, 'budget')
    })
})

test('init with an invalid answer exits 1 and writes nothing', async t => {
    await withRepo(async ctx => {
        const res = await init(ctx, ['1', '', '', '2', 'b', '', 'n', '3'])
        t.equal(res.code, 1, 'exits 1')
        t.ok(!ctx.repo.exists('.adversary.jsonc'), 'no config')
    })
})

/** A persona report as a model would write it: content keys only. */
function personaReport (
    findings:{ id:string, severity:string, title:string }[]
):string {
    const front = yaml.dump({
        verdict: findings.length ? 'conditional' : 'approve',
        findings: findings.map(f => ({ ...f, file: 'src/a.ts', line: 1 })),
        defended: [],
        withdrawn: []
    })
    const body = findings
        .map(f => `## ${f.id}: ${f.title}\n\nDetail for ${f.id}.\n`)
        .join('\n')
    return `---\n${front}---\n\n${body}`
}

/** A confirmed ruling as a model writes it: `likelihood` is required. */
const CONFIRMED = { ruling: 'confirmed', likelihood: 'likely' }
const CONFIRMED_CRITICAL = { ...CONFIRMED, severity: 'critical' }

function verifierReport (rulings:Record<string, unknown>):string {
    const front = yaml.dump({ rulings })
    const body = Object.keys(rulings)
        .map(id => `## ${id}\n\nEvidence for ${id}.\n`)
        .join('\n')
    return `---\n${front}---\n\n${body}`
}

const REPORTER_MATCH = 'You are the reporter'
const CANNED_OVERVIEW = 'CANNED_OVERVIEW_TEXT: the change adds a parser.'

/** The reporter's Overview, matched by a phrase only `reporter.md` has. */
function reporterResponse (stdout = CANNED_OVERVIEW):FakeResponse {
    return { match: REPORTER_MATCH, stdout }
}

/** Calls to personas and the verifier: every call but the reporter's. */
function reviewCalls (ctx:Ctx) {
    return ctx.fake.calls().filter(c => !c.stdin.includes(REPORTER_MATCH))
}

function reporterCalls (ctx:Ctx) {
    return ctx.fake.calls().filter(c => c.stdin.includes(REPORTER_MATCH))
}

/**
 * Canned responses: the verifier is matched first, by a phrase only
 * `verifier.md` contains; each persona by its own prompt; the reporter
 * last, by a phrase only `reporter.md` contains.
 */
function cannedScenario ():FakeResponse[] {
    return [
        {
            match: 'You are the verifier',
            stdout: verifierReport({
                'AUD-01': CONFIRMED_CRITICAL,
                'RED-01': { ruling: 'refuted' },
                'PRA-01': CONFIRMED
            })
        },
        {
            match: 'You are the **Auditor**',
            stdout: personaReport([
                { id: 'AUD-01', severity: 'warning', title: 'off by one' }
            ])
        },
        {
            match: 'You are the **Red-team**',
            stdout: personaReport([
                { id: 'RED-01', severity: 'warning', title: 'injection' }
            ])
        },
        {
            match: 'You are the **Pragmatist**',
            stdout: personaReport([
                { id: 'PRA-01', severity: 'info', title: 'naming' }
            ])
        },
        reporterResponse()
    ]
}

/** Staged, unstaged, and untracked changes, plus a file in outDir. */
function makeChanges (repo:TempRepo):void {
    repo.write('staged.txt', 'base\n')
    repo.write('unstaged.txt', 'base\n')
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'files')
    repo.write('staged.txt', 'STAGED_CHANGE\n')
    repo.git('add', 'staged.txt')
    repo.write('unstaged.txt', 'UNSTAGED_CHANGE\n')
    repo.write('untracked.txt', 'UNTRACKED_CHANGE\n')
    repo.write('.scratch/notes.md', 'OUTDIR_CONTENT\n')
}

/**
 * The canned scenario disputes RED-01; a budget of 1 keeps these
 * single-iteration tests to one iteration.
 */
const ONE_ITERATION_CONFIG = { ...CLAUDE_CONFIG, budget: 1 }

async function session (ctx:Ctx):Promise<RunResult> {
    ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
    makeChanges(ctx.repo)
    ctx.fake.setScenario({ responses: cannedScenario() })
    return run(ctx)
}

function personaCalls (ctx:Ctx) {
    return reviewCalls(ctx)
        .filter(c => !c.stdin.includes('You are the verifier'))
}

test('each persona receives every change and nothing from outDir',
    async t => {
        await withRepo(async ctx => {
            const res = await session(ctx)
            t.equal(res.code, 0, 'exits 0')
            const calls = personaCalls(ctx)
            t.equal(calls.length, 3, 'three persona processes')
            for (const call of calls) {
                t.ok(call.stdin.includes('STAGED_CHANGE'), 'staged')
                t.ok(call.stdin.includes('UNSTAGED_CHANGE'), 'unstaged')
                t.ok(call.stdin.includes('UNTRACKED_CHANGE'), 'untracked')
                t.ok(!call.stdin.includes('OUTDIR_CONTENT'), 'no outDir')
            }
        })
    })

/** Split a markdown file into parsed YAML frontmatter. */
function frontmatter (file:string):Record<string, unknown> {
    const text = fs.readFileSync(file, 'utf8')
    const m = text.match(/^---\n([\s\S]*?)\n---\n/)
    if (!m) throw new Error(`no frontmatter in ${file}`)
    return yaml.safeLoad(m[1]) as Record<string, unknown>
}

test('stdout is exactly the absolute path of the summary', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        const lines = res.stdout.split('\n')
        t.equal(lines.length, 2, 'one line')
        t.equal(lines[1], '', 'ends with a newline')
        const file = lines[0]
        t.ok(path.isAbsolute(file), 'absolute path')
        t.equal(
            path.relative(ctx.repo.dir, file),
            path.join('.scratch', 'review_01', 'README.md'),
            'review_NN/README.md in outDir'
        )
        t.ok(fs.existsSync(file), 'exists')
    })
})

test('reports and ledger exist with bookkeeping keys', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
        const personas = ['auditor', 'red-team', 'pragmatist']
        for (const persona of personas) {
            const file = path.join(dir, 'reviewer_01', `${persona}.md`)
            t.ok(fs.existsSync(file), `${persona}.md exists`)
            const front = frontmatter(file)
            t.equal(front.persona, persona, 'persona')
            t.equal(front.iteration, 1, 'iteration')
            t.equal(front.budget, 1, 'budget')
            t.equal(front.re, null, 're is null in iteration 1')
            t.equal(front.scope, '.', 'scope')
            t.equal(front.mode, 'diff', 'mode')
            t.ok(Array.isArray(front.findings), 'content keys kept')
        }

        const vfile = path.join(dir, 'verifier_01.md')
        t.ok(fs.existsSync(vfile), 'verifier_01.md exists')
        const v = frontmatter(vfile)
        t.equal(v.iteration, 1, 'verifier iteration')
        t.equal(v.budget, 1, 'verifier budget')
        t.equal(v.re, 'reviewer_01/README.md', 'verifier re')
        t.equal(v.scope, '.', 'verifier scope')
        t.equal(v.mode, 'diff', 'verifier mode')
        // RED-01 (warning) is refuted; the other two are confirmed
        t.equal(v.disputed, 1, 'CLI computes disputed')

        const ledger = JSON.parse(
            fs.readFileSync(path.join(dir, 'ledger.json'), 'utf8')
        )
        t.deepEqual(
            ledger.findings.map((f:{ id:string }) => f.id).sort(),
            ['AUD-01', 'PRA-01', 'RED-01'],
            'ledger.json lists every finding'
        )
    })
})

test('summary verdict matches the ledger verdict', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
        const ledger = JSON.parse(
            fs.readFileSync(path.join(dir, 'ledger.json'), 'utf8')
        )
        const summary = frontmatter(path.join(dir, 'README.md'))
        // AUD-01 confirmed with the verifier's severity, critical
        t.equal(ledger.verdict, 'BLOCK', 'ledger verdict')
        t.equal(summary.verdict, 'BLOCK', 'summary verdict')
        for (const key of [
            'scope', 'ref', 'base', 'mode', 'input', 'budget',
            'iterations', 'outcome', 'degraded', 'counts', 'roles'
        ]) {
            t.ok(key in summary, `summary has ${key}`)
        }
        t.equal(summary.base, ctx.repo.git('rev-parse', 'HEAD').trim(),
            'base is the HEAD sha')
    })
})

test('consecutive runs number sessions; numbering passes 99', async t => {
    await withRepo(async ctx => {
        const first = await session(ctx)
        const second = await run(ctx)
        t.equal(first.code, 0, 'first run exits 0')
        t.equal(second.code, 0, 'second run exits 0')
        const out = path.join(ctx.repo.dir, '.scratch')
        t.ok(fs.existsSync(path.join(out, 'review_01', 'README.md')),
            'review_01')
        t.equal(second.stdout.trim(),
            path.join(out, 'review_02', 'README.md'), 'review_02')

        fs.mkdirSync(path.join(out, 'review_99'))
        const third = await run(ctx)
        t.equal(third.code, 0, 'third run exits 0')
        t.equal(third.stdout.trim(),
            path.join(out, 'review_100', 'README.md'), 'review_100')
    })
})

function flagValue (argv:string[], flag:string):string|undefined {
    const i = argv.indexOf(flag)
    return i === -1 ? undefined : argv[i + 1]
}

test('claude runs read-only, isolated, with the configured model',
    async t => {
        await withRepo(async ctx => {
            const res = await session(ctx)
            t.equal(res.code, 0, 'exits 0')
            const calls = ctx.fake.calls()
            t.equal(calls.length, 5, 'five claude processes')
            for (const call of calls) {
                const { argv } = call
                // the reporter defaults to the verifier's role
                const isVerifier =
                    call.stdin.includes('You are the verifier') ||
                    call.stdin.includes(REPORTER_MATCH)
                t.equal(call.harness, 'claude', 'invoked as claude')
                t.ok(argv.includes('--print'), 'print mode')
                t.equal(flagValue(argv, '--model'),
                    isVerifier ? 'fake-verifier' : 'fake-reviewer',
                    'configured model')
                const tools = (flagValue(argv, '--tools') ?? '')
                    .split(',').sort()
                t.deepEqual(tools, ['Glob', 'Grep', 'Read'],
                    'read-only tools')
                t.ok(argv.includes('--strict-mcp-config'), 'strict MCP')
                const mcp = JSON.parse(flagValue(argv, '--mcp-config') ?? '0')
                t.deepEqual(mcp, { mcpServers: {} }, 'empty MCP set')
                t.equal(flagValue(argv, '--setting-sources'), 'project',
                    'project settings only')
                t.ok(argv.includes('--no-session-persistence'),
                    'no persistence')
                t.equal(call.cwd, ctx.repo.dir, 'runs in the repo root')
            }
        })
    })

test('stderr has a start and a finish line for each process', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        const lines = res.stderr.split('\n')
        for (const name of ['auditor', 'red-team', 'pragmatist', 'verifier']) {
            const own = lines.filter(l => l.startsWith(`[adversary] ${name} `))
            t.equal(own.length, 2, `${name}: two lines`)
            t.ok(/\d+(\.\d+)?s\b/.test(own[1] ?? ''),
                `${name}: finish line has a duration`)
        }
    })
})

function listFiles (dir:string, prefix = ''):string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const rel = path.join(prefix, e.name)
        return e.isDirectory() ?
            listFiles(path.join(dir, e.name), rel) :
            [rel]
    })
}

test('only the CLI writes into the session directory', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
        t.deepEqual(listFiles(dir).sort(), [
            'README.md',
            'ledger.json',
            path.join('reviewer_01', 'README.md'),
            path.join('reviewer_01', 'auditor.md'),
            path.join('reviewer_01', 'pragmatist.md'),
            path.join('reviewer_01', 'red-team.md'),
            'verifier_01.md'
        ], 'exactly the files the CLI writes')
        for (const call of ctx.fake.calls()) {
            t.ok(!call.argv.some(a => a.includes('review_01')),
                'no agent is given a session path')
            t.ok(!call.argv.includes('--output-last-message'),
                'no output file for claude')
        }
        // the model wrote only content keys; the rest is injected
        const front = frontmatter(path.join(dir, 'reviewer_01',
            'auditor.md'))
        t.equal(front.persona, 'auditor', 'written from captured output')
    })
})

test('codex verifier runs exec read-only, ephemeral, no user config',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig(validConfig({
                budget: 1,
                reviewer: { harness: 'claude', model: 'fake-reviewer' },
                verifier: { harness: 'codex', model: 'fake-verifier' }
            }))
            makeChanges(ctx.repo)
            const [verifier, ...personas] = cannedScenario()
            ctx.fake.setScenario({
                responses: [
                    {
                        ...verifier,
                        harness: 'codex',
                        lastMessage: verifier.stdout,
                        stdout: 'codex progress chatter, not a report'
                    },
                    ...personas
                ]
            })
            const res = await run(ctx)
            t.equal(res.code, 0, 'exits 0')

            const calls = reviewCalls(ctx)
                .filter(c => c.harness === 'codex')
            t.equal(calls.length, 1, 'one codex verifier process')
            const argv = calls[0]?.argv ?? []
            t.equal(argv[0], 'exec', 'exec subcommand')
            t.equal(flagValue(argv, '--model'), 'fake-verifier', 'model')
            t.equal(flagValue(argv, '--sandbox'), 'read-only',
                'read-only sandbox')
            t.ok(argv.includes('--ephemeral'), 'ephemeral')
            t.ok(argv.includes('--ignore-user-config'), 'no user config')
            t.ok(flagValue(argv, '--output-last-message'),
                'final message file')
            t.ok(calls[0]?.stdin.includes('You are the verifier'),
                'prompt on stdin')

            const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
            const v = frontmatter(path.join(dir, 'verifier_01.md'))
            t.deepEqual(Object.keys(v.rulings as object).sort(),
                ['AUD-01', 'PRA-01', 'RED-01'],
                'report is the final message file')
            const summary = frontmatter(path.join(dir, 'README.md'))
            t.equal(summary.outcome, 'budget-exhausted', 'not aborted')
        })
    })

/**
 * A one-iteration session with every role on `harness`, at `effort`
 * when given. Returns the argv of every call.
 */
async function effortSession (
    ctx:Ctx,
    harness:string,
    effort?:string
):Promise<{ res:RunResult, argvs:string[][] }> {
    ctx.repo.writeConfig(effortConfig(harness, effort))
    makeChanges(ctx.repo)
    ctx.fake.setScenario({
        responses: cannedScenario().map(r => ({ ...r, lastMessage: r.stdout }))
    })
    const res = await run(ctx)
    return { res, argvs: ctx.fake.calls().map(c => c.argv) }
}

/** The value after each `-c`, as codex reads config overrides. */
function configOverrides (argv:string[]):string[] {
    return argv.flatMap((a, i) => a === '-c' ? [argv[i + 1]] : [])
}

test('a claude role with effort passes --effort', async t => {
    await withRepo(async ctx => {
        const { res, argvs } = await effortSession(ctx, 'claude', 'xhigh')
        t.equal(res.code, 0, 'exits 0')
        t.ok(argvs.length >= 5, 'every role ran')
        for (const argv of argvs) {
            t.equal(flagValue(argv, '--effort'), 'xhigh', 'effort flag')
        }
    })
})

test('a codex role with effort passes model_reasoning_effort', async t => {
    await withRepo(async ctx => {
        const { res, argvs } = await effortSession(ctx, 'codex', 'ultra')
        t.equal(res.code, 0, 'exits 0')
        t.ok(argvs.length >= 5, 'every role ran')
        for (const argv of argvs) {
            t.deepEqual(configOverrides(argv),
                ['model_reasoning_effort=ultra'], 'config override')
            t.equal(argv[argv.length - 1], '-', 'prompt still from stdin')
        }
    })
})

test('a pi role with effort passes --thinking', async t => {
    await withRepo(async ctx => {
        const { res, argvs } = await effortSession(ctx, 'pi', 'minimal')
        t.equal(res.code, 0, 'exits 0')
        t.ok(argvs.length >= 5, 'every role ran')
        for (const argv of argvs) {
            t.equal(flagValue(argv, '--thinking'), 'minimal',
                'thinking flag')
        }
    })
})

test('a role without effort passes no effort flag', async t => {
    for (const harness of ['claude', 'codex', 'pi']) {
        await withRepo(async ctx => {
            const { res, argvs } = await effortSession(ctx, harness)
            t.equal(res.code, 0, 'exits 0: ' + harness)
            t.ok(argvs.length >= 5, 'every role ran')
            for (const argv of argvs) {
                t.ok(!argv.includes('--effort'), 'no --effort')
                t.ok(!argv.includes('--thinking'), 'no --thinking')
                t.ok(!argv.includes('-c'), 'no config override')
                t.ok(!argv.some(a => a.includes('reasoning_effort')),
                    'no reasoning effort')
            }
        })
    }
})

test('the summary roles carry effort only when it is set', async t => {
    await withRepo(async ctx => {
        const { res } = await effortSession(ctx, 'pi', 'high')
        t.equal(res.code, 0, 'exits 0')
        const roles = summaryFromStdout(res).roles as Record<string, object>
        t.deepEqual(roles.reviewer,
            { harness: 'pi', model: 'fake-reviewer', effort: 'high' },
            'reviewer effort')
        t.deepEqual(roles.verifier,
            { harness: 'pi', model: 'fake-verifier', effort: 'high' },
            'verifier effort')
    })
    await withRepo(async ctx => {
        const { res } = await effortSession(ctx, 'pi')
        t.equal(res.code, 0, 'exits 0')
        const roles = summaryFromStdout(res).roles as Record<string, object>
        for (const role of Object.values(roles)) {
            t.ok(!('effort' in role), 'no effort key')
        }
    })
})

/** Reviewer on pi, verifier on codex, canned reports, one iteration. */
async function piCodexSession (ctx:Ctx):Promise<RunResult> {
    ctx.repo.writeConfig(validConfig({
        budget: 1,
        reviewer: { harness: 'pi', model: 'pi-reviewer' },
        verifier: { harness: 'codex', model: 'codex-verifier' }
    }))
    makeChanges(ctx.repo)
    ctx.fake.setScenario({ responses: cannedScenario() })
    return run(ctx)
}

test('pi reviewer runs in print mode with read-only tools, isolated',
    async t => {
        await withRepo(async ctx => {
            const res = await piCodexSession(ctx)
            t.equal(res.code, 0, 'exits 0')
            const calls = ctx.fake.calls().filter(c => c.harness === 'pi')
            t.equal(calls.length, 3, 'three pi persona processes')
            for (const { argv, stdin, cwd } of calls) {
                t.ok(argv.includes('--print'), 'print mode')
                t.equal(flagValue(argv, '--model'), 'pi-reviewer', 'model')
                const tools = (flagValue(argv, '--tools') ?? '')
                    .split(',').sort()
                t.deepEqual(tools, ['find', 'grep', 'ls', 'read'],
                    'read-only tools')
                t.ok(argv.includes('--no-session'), 'no session')
                t.ok(argv.includes('--no-mcp'), 'no MCP')
                t.ok(argv.includes('--no-extensions'), 'no extensions')
                t.ok(argv.includes('--no-skills'), 'no skills')
                t.ok(!argv.includes('--no-context-files'),
                    'context files stay enabled')
                t.ok(stdin.includes('UNTRACKED_CHANGE'), 'prompt on stdin')
                t.equal(cwd, ctx.repo.dir, 'runs in the repo root')
            }
        })
    })

test('a session with pi reviewer and codex verifier completes',
    async t => {
        await withRepo(async ctx => {
            const res = await piCodexSession(ctx)
            t.equal(res.code, 0, 'exits 0')
            const file = res.stdout.trim()
            t.ok(fs.existsSync(file), 'summary path printed')
            const summary = frontmatter(file)
            const roles = summary.roles as Record<string, {
                harness:string, model:string
            }>
            t.deepEqual(roles.reviewer,
                { harness: 'pi', model: 'pi-reviewer' }, 'reviewer role')
            t.deepEqual(roles.verifier,
                { harness: 'codex', model: 'codex-verifier' },
                'verifier role')
            t.notEqual(summary.outcome, 'aborted', 'verifier ruled')
            t.equal(summary.verdict, 'BLOCK', 'verdict from the rulings')
        })
    })

function summaryFromStdout (res:RunResult):Record<string, unknown> {
    return frontmatter(res.stdout.trim())
}

/**
 * A `feature` branch with a commit, and a later commit on `main` that
 * the feature branch does not have. Returns the branch-point sha.
 */
function featureBranch (repo:TempRepo):string {
    const branchPoint = repo.git('rev-parse', 'HEAD').trim()
    repo.git('checkout', '-q', '-b', 'feature')
    repo.write('feature.txt', 'FEATURE_CHANGE\n')
    repo.git('add', 'feature.txt')
    repo.git('commit', '-q', '-m', 'feature')
    repo.git('checkout', '-q', 'main')
    repo.write('main.txt', 'MAIN_AFTER_BRANCH\n')
    repo.git('add', 'main.txt')
    repo.git('commit', '-q', '-m', 'main')
    repo.git('checkout', '-q', 'feature')
    return branchPoint
}

test('a branch ref is diffed from the merge-base', async t => {
    await withRepo(async ctx => {
        const branchPoint = featureBranch(ctx.repo)
        ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx, ['main'])
        t.equal(res.code, 0, 'exits 0')
        for (const call of personaCalls(ctx)) {
            t.ok(call.stdin.includes('FEATURE_CHANGE'), 'feature commit')
            t.ok(!call.stdin.includes('MAIN_AFTER_BRANCH'),
                'nothing from main after the branch point')
        }
        const summary = summaryFromStdout(res)
        t.equal(summary.base, branchPoint, 'base is the merge-base')
        t.equal(summary.ref, 'main', 'ref recorded')
    })
})

test('a scope path limits the diff to that directory', async t => {
    await withRepo(async ctx => {
        ctx.repo.write('src/feature/a.txt', 'base\n')
        ctx.repo.write('src/other.txt', 'base\n')
        ctx.repo.git('add', '-A')
        ctx.repo.git('commit', '-q', '-m', 'files')
        ctx.repo.write('src/feature/a.txt', 'IN_SCOPE_EDIT\n')
        ctx.repo.write('src/feature/new.txt', 'IN_SCOPE_NEW\n')
        ctx.repo.write('src/other.txt', 'OUT_OF_SCOPE_EDIT\n')
        ctx.repo.write('top.txt', 'OUT_OF_SCOPE_NEW\n')
        ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx, ['./src/feature'])
        t.equal(res.code, 0, 'exits 0')
        const calls = personaCalls(ctx)
        t.equal(calls.length, 3, 'three persona processes')
        for (const call of calls) {
            t.ok(call.stdin.includes('IN_SCOPE_EDIT'), 'edit in scope')
            t.ok(call.stdin.includes('IN_SCOPE_NEW'), 'new file in scope')
            t.ok(!call.stdin.includes('OUT_OF_SCOPE_EDIT'), 'no edit outside')
            t.ok(!call.stdin.includes('OUT_OF_SCOPE_NEW'),
                'no new file outside')
        }
        const summary = summaryFromStdout(res)
        t.equal(summary.scope, 'src/feature', 'scope recorded')
        t.equal(summary.ref, null, 'no ref')
        t.equal(summary.base, ctx.repo.git('rev-parse', 'HEAD').trim(),
            'base is HEAD')
    })
})

test('scope and a sha diff that directory against the sha', async t => {
    await withRepo(async ctx => {
        ctx.repo.write('src/feature/a.txt', 'base\n')
        ctx.repo.write('src/other.txt', 'base\n')
        ctx.repo.git('add', '-A')
        ctx.repo.git('commit', '-q', '-m', 'files')
        const sha = ctx.repo.git('rev-parse', 'HEAD').trim()
        ctx.repo.write('src/feature/a.txt', 'COMMITTED_IN_SCOPE\n')
        ctx.repo.write('src/other.txt', 'COMMITTED_OUT_OF_SCOPE\n')
        ctx.repo.git('commit', '-q', '-am', 'later')
        ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx, ['./src/feature', sha])
        t.equal(res.code, 0, 'exits 0')
        const calls = personaCalls(ctx)
        t.equal(calls.length, 3, 'three persona processes')
        for (const call of calls) {
            t.ok(call.stdin.includes('COMMITTED_IN_SCOPE'),
                'commits after the sha, in scope')
            t.ok(!call.stdin.includes('COMMITTED_OUT_OF_SCOPE'),
                'nothing outside the scope')
        }
        const summary = summaryFromStdout(res)
        t.equal(summary.base, sha, 'base is the sha')
        t.equal(summary.ref, sha, 'ref recorded')
        t.equal(summary.scope, 'src/feature', 'scope recorded')
    })
})

test('a sha is used as given, not as a merge-base', async t => {
    await withRepo(async ctx => {
        featureBranch(ctx.repo)
        const mainTip = ctx.repo.git('rev-parse', 'main').trim()
        ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx, ['.', mainTip])
        t.equal(res.code, 0, 'exits 0')
        t.equal(summaryFromStdout(res).base, mainTip, 'base is the sha itself')
    })
})

/** Exit 1, nothing on stdout, no session, and no harness started. */
async function expectSetupError (
    t:Parameters<NonNullable<Parameters<typeof test>[1]>>[0],
    ctx:Ctx,
    args:string[],
    config:unknown = CLAUDE_CONFIG
):Promise<void> {
    ctx.repo.writeConfig(config)
    ctx.repo.write('changed.txt', 'CHANGE\n')
    ctx.fake.setScenario({ responses: cannedScenario() })
    const res = await run(ctx, args)
    t.equal(res.code, 1, 'exits 1')
    t.equal(res.stdout, '', 'stdout is empty')
    t.ok(!ctx.repo.exists('.scratch'), 'no session directory')
    t.equal(ctx.fake.calls().length, 0, 'no harness started')
}

/** A config whose every role is on `harness` with `effort`. */
function effortConfig (harness:string, effort?:unknown) {
    const role = (model:string) => effort === undefined ?
        { harness, model } :
        { harness, model, effort }
    return validConfig({
        budget: 1,
        reviewer: role('fake-reviewer'),
        verifier: role('fake-verifier')
    })
}

test('an effort outside the harness\'s set is a setup error', async t => {
    // each value is valid for some other harness, or for none
    const cases:[string, string][] = [
        ['claude', 'ultra'],
        ['claude', 'off'],
        ['codex', 'minimal'],
        ['codex', 'HIGH'],
        ['pi', 'ultra'],
        ['pi', '']
    ]
    for (const [harness, effort] of cases) {
        await withRepo(async ctx => {
            await expectSetupError(t, ctx, [], effortConfig(harness, effort))
        })
    }
})

test('a non-string effort is a setup error', async t => {
    for (const effort of [3, true, null, ['high'], { level: 'high' }]) {
        await withRepo(async ctx => {
            await expectSetupError(t, ctx, [], effortConfig('claude', effort))
        })
    }
})

test('an invalid reporter effort is a setup error', async t => {
    await withRepo(async ctx => {
        await expectSetupError(t, ctx, [], {
            ...CLAUDE_CONFIG,
            reporter: { harness: 'pi', model: 'r', effort: 'ultra' }
        })
    })
})

test('a name that is both a directory and a branch exits 1', async t => {
    await withRepo(async ctx => {
        ctx.repo.git('branch', 'feature')
        ctx.repo.write('feature/a.txt', 'x\n')
        await expectSetupError(t, ctx, ['feature'])
    })
})

test('a name that is neither a path nor a revision exits 1', async t => {
    await withRepo(async ctx => {
        await expectSetupError(t, ctx, ['no-such-thing'])
    })
})

test('a ref that does not resolve, after a scope, exits 1', async t => {
    await withRepo(async ctx => {
        await expectSetupError(t, ctx, ['.', 'no-such-ref'])
    })
})
const PERSONA_MATCH = {
    auditor: 'You are the **Auditor**',
    'red-team': 'You are the **Red-team**',
    pragmatist: 'You are the **Pragmatist**'
} as const
type Persona = keyof typeof PERSONA_MATCH
const PERSONA_NAMES = Object.keys(PERSONA_MATCH) as Persona[]
const VERIFIER_MATCH = 'You are the verifier'

interface Filed { id:string, severity:string, title:string }

/** A persona report that files new findings and defends old ones. */
function turnReport (o:{ findings?:Filed[], defended?:string[] }):string {
    const findings = o.findings ?? []
    const defended = o.defended ?? []
    const front = yaml.dump({
        verdict: findings.length ? 'conditional' : 'approve',
        findings: findings.map(f => ({ ...f, file: 'src/a.ts', line: 1 })),
        defended,
        withdrawn: []
    })
    const body = [
        ...findings.map(f => `## ${f.id}: ${f.title}\n\nDetail for ${f.id}.\n`),
        ...defended.map(id => `## ${id}: defended\n\nDefense of ${id}.\n`)
    ].join('\n')
    return `---\n${front}---\n\n${body}`
}

/** The prompt text that marks iteration `n` (persona or verifier). */
function iterationMatch (n:number):string {
    return `Iteration: ${n} of`
}

/**
 * Per iteration (1-based index), each persona's report and the
 * verifier's rulings. A persona with no report for an iteration files
 * nothing.
 */
interface Turn {
    personas?:Partial<Record<Persona, string>>;
    rulings:Record<string, unknown>;
}

function loopScenario (turns:Turn[]):FakeResponse[] {
    const responses:FakeResponse[] = []
    turns.forEach((turn, i) => {
        responses.push({
            match: [VERIFIER_MATCH, iterationMatch(i + 1)],
            stdout: verifierReport(turn.rulings)
        })
    })
    turns.forEach((turn, i) => {
        for (const persona of PERSONA_NAMES) {
            const text = turn.personas?.[persona]
            if (text === undefined) continue
            responses.push({
                match: [PERSONA_MATCH[persona], iterationMatch(i + 1)],
                stdout: text
            })
        }
    })
    responses.push(reporterResponse())
    // anything else (later iterations) files nothing
    responses.push({ stdout: turnReport({}) })
    return responses
}

function loopSession (
    ctx:Ctx,
    turns:Turn[],
    args:string[] = []
):Promise<RunResult> {
    ctx.repo.writeConfig(CLAUDE_CONFIG)
    makeChanges(ctx.repo)
    ctx.fake.setScenario({ responses: loopScenario(turns) })
    return run(ctx, args)
}

/**
 * Calls grouped by iteration, in log order: each iteration's persona
 * calls end with that iteration's verifier call.
 */
function callsByIteration (ctx:Ctx) {
    const iterations:{
        personas:Partial<Record<Persona, string>>;
        verifier?:string;
    }[] = [{ personas: {} }]
    for (const call of ctx.fake.calls()) {
        const current = iterations[iterations.length - 1]
        if (call.stdin.includes(VERIFIER_MATCH)) {
            current.verifier = call.stdin
            iterations.push({ personas: {} })
            continue
        }
        const persona = PERSONA_NAMES.find(p => {
            return call.stdin.includes(PERSONA_MATCH[p])
        })
        if (persona) current.personas[persona] = call.stdin
    }
    if (!iterations[iterations.length - 1].verifier) iterations.pop()
    return iterations
}

function sessionDir (ctx:Ctx):string {
    return path.join(ctx.repo.dir, '.scratch', 'review_01')
}

function readLedger (ctx:Ctx) {
    return JSON.parse(
        fs.readFileSync(path.join(sessionDir(ctx), 'ledger.json'), 'utf8')
    ) as { findings:{ id:string, status:string }[] }
}

/** Iteration 1 disputes AUD-01 only; iteration 2 confirms it. */
const DISPUTE_AUD_01:Turn[] = [
    {
        personas: {
            auditor: turnReport({
                findings: [
                    { id: 'AUD-01', severity: 'warning', title: 'off by one' }
                ]
            }),
            'red-team': turnReport({
                findings: [
                    { id: 'RED-01', severity: 'warning', title: 'injection' }
                ]
            }),
            pragmatist: turnReport({
                findings: [
                    { id: 'PRA-01', severity: 'warning', title: 'naming' }
                ]
            })
        },
        rulings: {
            'AUD-01': { ruling: 'refuted' },
            'RED-01': CONFIRMED,
            'PRA-01': CONFIRMED
        }
    },
    {
        personas: { auditor: turnReport({ defended: ['AUD-01'] }) },
        rulings: { 'AUD-01': CONFIRMED }
    }
]

test('iteration 2 sends a disputed ruling only to its persona',
    async t => {
        await withRepo(async ctx => {
            const res = await loopSession(ctx, DISPUTE_AUD_01)
            t.equal(res.code, 0, 'exits 0')
            const second = callsByIteration(ctx)[1]
            t.ok(second, 'an iteration 2 ran')
            const p = second?.personas ?? {}
            t.ok(p.auditor?.includes('Evidence for AUD-01.'),
                'auditor gets the verifier section for AUD-01')
            t.ok(p.auditor?.includes('Detail for AUD-01.'),
                'auditor gets its own open finding')
            t.ok(p['red-team'] !== undefined, 'red-team ran')
            t.ok(p.pragmatist !== undefined, 'pragmatist ran')
            t.ok(!p['red-team']?.includes('Evidence for AUD-01.'),
                'red-team does not')
            t.ok(!p.pragmatist?.includes('Evidence for AUD-01.'),
                'pragmatist does not')
            t.ok(!p['red-team']?.includes('Evidence for RED-01.'),
                'a confirmed ruling is not sent back')
        })
    })

test('iteration 2 lists confirmed IDs and the next free ID', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, [
            {
                personas: {
                    'red-team': turnReport({
                        findings: [
                            { id: 'RED-01', severity: 'warning', title: 'a' },
                            { id: 'RED-02', severity: 'warning', title: 'b' },
                            { id: 'RED-03', severity: 'warning', title: 'c' }
                        ]
                    })
                },
                rulings: {
                    'RED-01': CONFIRMED,
                    'RED-02': { ruling: 'refuted' },
                    'RED-03': CONFIRMED
                }
            },
            {
                personas: {
                    'red-team': turnReport({ defended: ['RED-02'] })
                },
                rulings: { 'RED-02': CONFIRMED }
            }
        ])
        t.equal(res.code, 0, 'exits 0')
        const stdin = callsByIteration(ctx)[1]?.personas['red-team'] ?? ''
        t.ok(stdin.includes('RED-01'), 'confirmed RED-01 listed')
        t.ok(stdin.includes('RED-03'), 'confirmed RED-03 listed')
        t.ok(!stdin.includes('Evidence for RED-01.'),
            'a confirmed ruling is not sent back')
        t.ok(stdin.includes('RED-04'), 'next free ID is RED-04')
        t.ok(!stdin.includes('RED-05'), 'and not past it')
    })
})

test('the iteration-2 verifier gets its own section for each defended ID',
    async t => {
        await withRepo(async ctx => {
            const res = await loopSession(ctx, DISPUTE_AUD_01)
            t.equal(res.code, 0, 'exits 0')
            const verifier = callsByIteration(ctx)[1]?.verifier ?? ''
            t.ok(verifier.includes('Defense of AUD-01.'),
                'it gets the defense')
            t.ok(verifier.includes('Evidence for AUD-01.'),
                'it gets its iteration-1 section for AUD-01')
            t.ok(!verifier.includes('Evidence for RED-01.'),
                'not its section for an undefended ID')
        })
    })

test('a section under another persona\'s ID does not replace it',
    async t => {
        await withRepo(async ctx => {
            const turns = structuredClone(DISPUTE_AUD_01)
            const personas = turns[0].personas ?? {}
            personas.pragmatist = personas.pragmatist +
                '\n## AUD-01: overlap\n\nPRAGMATIST_ON_AUD_01.\n'
            const res = await loopSession(ctx, turns)
            t.equal(res.code, 0, 'exits 0')
            const auditor = callsByIteration(ctx)[1]?.personas.auditor ?? ''
            t.ok(auditor.includes('Detail for AUD-01.'),
                'auditor gets its own section for AUD-01')
            t.ok(!auditor.includes('PRAGMATIST_ON_AUD_01'),
                'not the pragmatist\'s section')
        })
    })

function summaryOf (ctx:Ctx):Record<string, unknown> {
    return frontmatter(path.join(sessionDir(ctx), 'README.md'))
}

test('disputed: 0 ends the session as converged', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, DISPUTE_AUD_01)
        t.equal(res.code, 0, 'exits 0')
        t.equal(callsByIteration(ctx).length, 2, 'two iterations ran')
        const v = frontmatter(path.join(sessionDir(ctx), 'verifier_02.md'))
        t.equal(v.disputed, 0, 'the last verifier disputes nothing')
        const summary = summaryOf(ctx)
        t.equal(summary.outcome, 'converged', 'outcome')
        t.equal(summary.iterations, 2, 'iterations')
        t.equal(summary.budget, 3, 'budget from the config')
    })
})

/**
 * The auditor files a new warning each iteration and defends every
 * open one; the verifier refutes everything.
 */
function alwaysDisputed (iterations:number):Turn[] {
    const refuted = { ruling: 'refuted' }
    const ids = Array.from({ length: iterations }, (_, i) => `AUD-0${i + 1}`)
    return ids.map((id, i) => ({
        personas: {
            auditor: turnReport({
                findings: [{ id, severity: 'warning', title: `bug ${id}` }],
                defended: ids.slice(0, i)
            })
        },
        // only what is open: filed so far, not yet closed as unresolved
        rulings: Object.fromEntries(ids.slice(0, i + 1)
            .map(x => [x, refuted]))
    }))
}

test('with disputes every iteration the budget runs out', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, alwaysDisputed(4))
        t.equal(res.code, 0, 'exits 0')
        t.equal(callsByIteration(ctx).length, 3, 'exactly budget iterations')
        const summary = summaryOf(ctx)
        t.equal(summary.outcome, 'budget-exhausted', 'outcome')
        t.equal(summary.iterations, 3, 'iterations')
        const statuses = Object.fromEntries(readLedger(ctx).findings
            .map(f => [f.id, f.status]))
        t.deepEqual(statuses, {
            'AUD-01': 'unresolved',
            'AUD-02': 'unresolved',
            'AUD-03': 'unresolved'
        }, 'still-disputed findings are unresolved')
    })
})

test('all three personas run in every iteration', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, alwaysDisputed(3))
        t.equal(res.code, 0, 'exits 0')
        const iterations = callsByIteration(ctx)
        t.equal(iterations.length, 3, 'three iterations')
        iterations.forEach((it, i) => {
            t.deepEqual(Object.keys(it.personas).sort(),
                ['auditor', 'pragmatist', 'red-team'],
                `iteration ${i + 1}: every persona`)
        })
        t.equal(reviewCalls(ctx).length, 12, 'one call each, no extras')
    })
})

test('--budget 2 overrides a config budget of 3', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, alwaysDisputed(3),
            ['--budget', '2'])
        t.equal(res.code, 0, 'exits 0')
        t.equal(callsByIteration(ctx).length, 2, 'two iterations ran')
        const summary = summaryOf(ctx)
        t.equal(summary.budget, 2, 'summary budget')
        t.equal(summary.iterations, 2, 'iterations')
        t.equal(summary.outcome, 'budget-exhausted', 'outcome')
        const v = frontmatter(path.join(sessionDir(ctx), 'verifier_02.md'))
        t.equal(v.budget, 2, 'reports carry the effective budget')
        const statuses = readLedger(ctx).findings.map(f => f.status)
        t.deepEqual(statuses, ['unresolved', 'unresolved'],
            'the ledger closes disputes at the effective budget')
    })
})

for (const value of ['0', 'abc', '1.5', '-1']) {
    test(`--budget ${value} exits 1 before any session exists`, async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig(CLAUDE_CONFIG)
            makeChanges(ctx.repo)
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx, ['--budget', value])
            t.equal(res.code, 1, 'exits 1')
            t.equal(res.stdout, '', 'stdout is empty')
            t.ok(!ctx.repo.exists('.scratch/review_01'), 'no session')
            t.equal(ctx.fake.calls().length, 0, 'no harness ran')
        })
    })
}

test('--budget with no value exits 1 before any session exists',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig(CLAUDE_CONFIG)
            makeChanges(ctx.repo)
            const res = await run(ctx, ['--budget'])
            t.equal(res.code, 1, 'exits 1')
            t.ok(!ctx.repo.exists('.scratch/review_01'), 'no session')
        })
    })

const DEBUG_PROMPT = /^(\d+)-([a-z-]+)\.prompt\.md$/

/** Prompt files in `debug/`, keyed by their invocation prefix. */
function debugPrompts (debugDir:string):Map<string, string> {
    const out = new Map<string, string>()
    for (const name of fs.readdirSync(debugDir)) {
        const m = name.match(DEBUG_PROMPT)
        if (!m) continue
        out.set(`${m[1]}-${m[2]}`,
            fs.readFileSync(path.join(debugDir, name), 'utf8'))
    }
    return out
}

test('--debug writes one prompt file per process, equal to its stdin',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
            makeChanges(ctx.repo)
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx, ['--debug'])
            t.equal(res.code, 0, 'exits 0')
            const debugDir = path.join(ctx.repo.dir, '.scratch',
                'review_01', 'debug')
            t.ok(fs.existsSync(debugDir), 'debug/ exists')
            const prompts = [...debugPrompts(debugDir).values()].sort()
            const stdins = ctx.fake.calls().map(c => c.stdin).sort()
            t.equal(prompts.length, 5, 'one prompt per process')
            t.deepEqual(prompts, stdins, 'each prompt equals its stdin')
        })
    })

test('--debug writes raw stdout and stderr per process, even on failure',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
            makeChanges(ctx.repo)
            const responses:FakeResponse[] = cannedScenario()
                .map((r, i) => ({ ...r, stderr: `ERR_${i}\n` }))
            // the pragmatist fails: its partial output is still kept, and
            // the verifier rules only on what is open
            responses[0] = {
                ...responses[0],
                stdout: verifierReport({
                    'AUD-01': CONFIRMED_CRITICAL,
                    'RED-01': { ruling: 'refuted' }
                })
            }
            responses[3] = {
                ...responses[3],
                stdout: 'PARTIAL_OUT\n',
                exitCode: 1
            }
            ctx.fake.setScenario({ responses })
            const res = await run(ctx, ['--debug'])
            t.equal(res.code, 0, 'exits 0')
            const debugDir = path.join(ctx.repo.dir, '.scratch',
                'review_01', 'debug')
            const prompts = debugPrompts(debugDir)
            t.equal(prompts.size, 6,
                'six invocations: the failing persona is retried')
            for (const [base, prompt] of prompts) {
                const expected = responses.find(r => {
                    return [r.match ?? ''].flat()
                        .every(m => prompt.includes(m))
                })
                const out = path.join(debugDir, base + '.stdout.txt')
                const err = path.join(debugDir, base + '.stderr.txt')
                t.ok(fs.existsSync(out), `${base}: stdout file`)
                t.ok(fs.existsSync(err), `${base}: stderr file`)
                if (!fs.existsSync(out) || !fs.existsSync(err)) continue
                // the raw claude stream-json, final message in its result
                const events = fs.readFileSync(out, 'utf8')
                    .split('\n')
                    .filter(Boolean)
                    .map(l => JSON.parse(l) as {
                        type:string;
                        result?:string;
                    })
                t.equal(events[0]?.type, 'system', `${base}: raw stream`)
                t.equal(events.find(e => e.type === 'result')?.result,
                    expected?.stdout, `${base}: raw stdout`)
                t.equal(fs.readFileSync(err, 'utf8'), expected?.stderr,
                    `${base}: raw stderr`)
            }
        })
    })

test('without --debug no debug/ directory exists', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
        t.ok(fs.existsSync(dir), 'session directory exists')
        t.ok(!fs.existsSync(path.join(dir, 'debug')), 'no debug/')
    })
})

/**
 * Commit the config and everything else, so the diff from HEAD is
 * empty and the session falls back to full mode.
 */
function cleanTree (repo:TempRepo, config:unknown = ONE_ITERATION_CONFIG) {
    repo.writeConfig(config)
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'clean')
}

test('a clean tree runs in full mode with every tracked file', async t => {
    await withRepo(async ctx => {
        ctx.repo.write('src/a.ts', 'TRACKED_A\n')
        ctx.repo.write('lib/b.md', 'TRACKED_B\n')
        cleanTree(ctx.repo)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        t.equal(summaryFromStdout(res).mode, 'full', 'summary mode is full')
        const calls = personaCalls(ctx)
        t.equal(calls.length, 3, 'three persona processes')
        for (const call of calls) {
            t.ok(call.stdin.includes('TRACKED_A'), 'first tracked file')
            t.ok(call.stdin.includes('TRACKED_B'), 'second tracked file')
        }
    })
})

/**
 * Committed files full mode must skip, each holding a marker that must
 * not reach a prompt, plus one reviewable file.
 */
function excludedFiles (repo:TempRepo, dir = ''):void {
    repo.write(`${dir}bin.dat`, 'BINARY_MARKER\0\x01\x02\n')
    repo.write(`${dir}package-lock.json`, '{"LOCKFILE_MARKER": 1}\n')
    repo.write(`${dir}yarn.lock`, 'YARN_LOCK_MARKER\n')
    repo.write(`${dir}app.min.js`, 'MINIFIED_MARKER;\n')
    repo.write(`${dir}EMPTY_FILE_MARKER.txt`, '')
}

test('full mode skips binary, lock, minified, empty, and outDir files',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.write('keep.ts', 'REVIEWABLE_MARKER\n')
            excludedFiles(ctx.repo)
            ctx.repo.write('.scratch/notes.md', 'OUTDIR_MARKER\n')
            cleanTree(ctx.repo)
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx)
            t.equal(res.code, 0, 'exits 0')
            const calls = personaCalls(ctx)
            t.equal(calls.length, 3, 'three persona processes')
            for (const call of calls) {
                t.ok(call.stdin.includes('REVIEWABLE_MARKER'), 'kept file')
                for (const marker of [
                    'BINARY_MARKER',
                    'LOCKFILE_MARKER',
                    'YARN_LOCK_MARKER',
                    'MINIFIED_MARKER',
                    'EMPTY_FILE_MARKER',
                    'OUTDIR_MARKER'
                ]) {
                    t.ok(!call.stdin.includes(marker), `no ${marker}`)
                }
            }
        })
    })

test('a clean scope with only excluded files exits 2, no session',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.write('keep.ts', 'REVIEWABLE_MARKER\n')
            excludedFiles(ctx.repo, 'only/')
            cleanTree(ctx.repo)
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx, ['./only'])
            t.equal(res.code, 2, 'exits 2')
            t.equal(res.stdout, '', 'stdout is empty')
            const outDir = path.join(ctx.repo.dir, '.scratch')
            const sessions = fs.existsSync(outDir) ?
                fs.readdirSync(outDir).filter(n => n.startsWith('review_')) :
                []
            t.deepEqual(sessions, [], 'no review_NN directory')
            t.equal(ctx.fake.calls().length, 0, 'no harness started')
        })
    })

test('full-mode persona and verifier reports carry mode: full',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.write('src/a.ts', 'TRACKED_A\n')
            cleanTree(ctx.repo)
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx)
            t.equal(res.code, 0, 'exits 0')
            const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
            for (const persona of ['auditor', 'red-team', 'pragmatist']) {
                const file = path.join(dir, 'reviewer_01', `${persona}.md`)
                t.equal(frontmatter(file).mode, 'full', `${persona} mode`)
            }
            t.equal(frontmatter(path.join(dir, 'verifier_01.md')).mode,
                'full', 'verifier mode')
        })
    })

test('--full reviews every file even when the tree has changes',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.write('src/a.ts', 'UNCHANGED_A\n')
            cleanTree(ctx.repo)
            ctx.repo.write('src/b.ts', 'CHANGED_B\n')
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx, ['--full'])
            t.equal(res.code, 0, 'exits 0')
            t.equal(summaryFromStdout(res).mode, 'full', 'summary mode')
            const calls = personaCalls(ctx)
            t.equal(calls.length, 3, 'three persona processes')
            for (const call of calls) {
                t.ok(call.stdin.includes('UNCHANGED_A'), 'unchanged file')
                t.ok(call.stdin.includes('CHANGED_B'), 'changed file')
            }
        })
    })

test('--full with a scope reviews only that directory', async t => {
    await withRepo(async ctx => {
        ctx.repo.write('src/a.ts', 'IN_SCOPE\n')
        ctx.repo.write('lib/b.ts', 'OUT_OF_SCOPE\n')
        cleanTree(ctx.repo)
        ctx.repo.write('lib/c.ts', 'CHANGED_OUT_OF_SCOPE\n')
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx, ['--full', './src'])
        t.equal(res.code, 0, 'exits 0')
        const summary = summaryFromStdout(res)
        t.equal(summary.mode, 'full', 'summary mode')
        t.equal(summary.scope, 'src', 'summary scope')
        for (const call of personaCalls(ctx)) {
            t.ok(call.stdin.includes('IN_SCOPE'), 'file in scope')
            t.ok(!call.stdin.includes('OUT_OF_SCOPE'), 'nothing outside')
        }
    })
})

test('--full with a ref exits 1 before any session exists', async t => {
    await withRepo(async ctx => {
        await expectSetupError(t, ctx, ['--full', '.', 'HEAD'])
    })
})

test('--full with a single name that is only a ref exits 1', async t => {
    await withRepo(async ctx => {
        await expectSetupError(t, ctx, ['--full', 'HEAD'])
    })
})

/** A phrase only a retry prompt contains: the appended error heading. */
const RETRY_MATCH = 'Your previous reply was rejected'

const CONFIRM_ALL = {
    'AUD-01': CONFIRMED,
    'RED-01': CONFIRMED,
    'PRA-01': CONFIRMED
}

/**
 * A one-iteration session where every persona files one warning and the
 * verifier gives `rulings` (by default, confirms all three). The
 * `overrides` persona responses are tried before the defaults.
 */
function retrySession (
    ctx:Ctx,
    overrides:FakeResponse[],
    opts:{
        config?:Record<string, unknown>;
        rulings?:Record<string, unknown>;
        verifier?:FakeResponse[];
    } = {}
):Promise<RunResult> {
    ctx.repo.writeConfig(opts.config ?? ONE_ITERATION_CONFIG)
    makeChanges(ctx.repo)
    ctx.fake.setScenario({
        responses: [
            ...(opts.verifier ?? []),
            {
                match: VERIFIER_MATCH,
                stdout: verifierReport(opts.rulings ?? CONFIRM_ALL)
            },
            ...overrides,
            ...PERSONA_NAMES.map(p => ({
                match: PERSONA_MATCH[p],
                stdout: turnReport({
                    findings: [{
                        id: `${{
 auditor: 'AUD',
'red-team': 'RED',
                    pragmatist: 'PRA'
}[p]}-01`,
                        severity: 'warning',
                        title: `${p} bug`
                    }]
                })
            }))
        ]
    })
    return run(ctx)
}

function callsOf (ctx:Ctx, persona:Persona) {
    return ctx.fake.calls()
        .filter(c => c.stdin.includes(PERSONA_MATCH[persona]))
        .filter(c => !c.stdin.includes(VERIFIER_MATCH))
}

test('malformed persona output is retried once with the error appended',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [{
                match: [PERSONA_MATCH.auditor, RETRY_MATCH],
                stdout: turnReport({
                    findings: [
                        { id: 'AUD-01', severity: 'warning', title: 'bug' }
                    ]
                })
            }, {
                match: PERSONA_MATCH.auditor,
                stdout: 'not a report at all'
            }])
            t.equal(res.code, 0, 'exits 0')
            const calls = callsOf(ctx, 'auditor')
            t.equal(calls.length, 2, 'the auditor is invoked twice')
            const [first, retry] = calls
            t.ok(retry?.stdin.startsWith(first?.stdin ?? '\0'),
                'the retry starts with the original prompt')
            t.ok((retry?.stdin.length ?? 0) > (first?.stdin.length ?? 0),
                'and has the error appended')
            t.ok(fs.existsSync(path.join(sessionDir(ctx), 'reviewer_01',
                'auditor.md')), 'the retry report is written')
            const statuses = Object.fromEntries(readLedger(ctx).findings
                .map(f => [f.id, f.status]))
            t.equal(statuses['AUD-01'], 'confirmed', 'its finding is ruled')
        })
    })

function isAlive (pid:number):boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test('a persona that hangs past timeout is killed and retried once',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [{
                match: [PERSONA_MATCH.auditor, RETRY_MATCH],
                stdout: turnReport({
                    findings: [
                        { id: 'AUD-01', severity: 'warning', title: 'bug' }
                    ]
                })
            }, {
                match: PERSONA_MATCH.auditor,
                hang: true
            }], {
                // long enough for a loaded machine to start the fakes
                config: { ...ONE_ITERATION_CONFIG, timeout: 5 }
            })
            t.equal(res.code, 0, 'exits 0')
            t.equal(callsOf(ctx, 'auditor').length, 2,
                'the auditor is invoked twice')
            const pids = ctx.fake.hungPids()
            t.equal(pids.length, 2, 'the hung fake and its descendant')
            // SIGKILL is immediate, but reaping an orphan is not
            const deadline = Date.now() + 2000
            while (pids.some(isAlive) && Date.now() < deadline) {
                await new Promise(resolve => setTimeout(resolve, 50))
            }
            t.deepEqual(pids.filter(isAlive), [], 'no process is left')
            t.ok(fs.existsSync(path.join(sessionDir(ctx), 'reviewer_01',
                'auditor.md')), 'the retry report is written')
        })
    })

test('a retry that still omits a disputed ID records it as dropped',
    async t => {
        await withRepo(async ctx => {
            const res = await loopSession(ctx, [
                {
                    personas: {
                        auditor: turnReport({
                            findings: [
                                { id: 'AUD-01', severity: 'warning', title: 'bug' }
                            ]
                        })
                    },
                    rulings: { 'AUD-01': { ruling: 'refuted' } }
                },
                {
                    // AUD-01 is neither defended nor withdrawn, twice
                    personas: { auditor: turnReport({}) },
                    rulings: {}
                }
            ])
            t.equal(res.code, 0, 'exits 0')
            const second = ctx.fake.calls()
                .filter(c => c.stdin.includes(PERSONA_MATCH.auditor))
                .filter(c => c.stdin.includes(iterationMatch(2)))
                .filter(c => !c.stdin.includes(VERIFIER_MATCH))
            t.equal(second.length, 2, 'the auditor is retried')
            const ledger = JSON.parse(fs.readFileSync(
                path.join(sessionDir(ctx), 'ledger.json'), 'utf8'))
            const entry = ledger.findings
                .find((f:{ id:string }) => f.id === 'AUD-01')
            t.equal(entry?.status, 'withdrawn', 'AUD-01 is withdrawn')
            t.equal(entry?.dropped, true, 'and marked dropped')
            t.equal(summaryOf(ctx).degraded, false, 'not a failure')
        })
    })

test('a persona that fails twice is left out; the session is degraded',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [{
                match: PERSONA_MATCH.pragmatist,
                stdout: 'PARTIAL\n',
                exitCode: 1
            }], { rulings: { 'AUD-01': CONFIRMED, 'RED-01': CONFIRMED } })
            t.equal(res.code, 0, 'exits 0')
            t.equal(callsOf(ctx, 'pragmatist').length, 2,
                'the pragmatist is invoked twice')
            const reviewerDir = path.join(sessionDir(ctx), 'reviewer_01')
            t.ok(!fs.existsSync(path.join(reviewerDir, 'pragmatist.md')),
                'no pragmatist report')
            t.ok(fs.existsSync(path.join(reviewerDir, 'auditor.md')),
                'the other personas reported')
            const verifier = ctx.fake.calls()
                .filter(c => c.stdin.includes(VERIFIER_MATCH))
            t.equal(verifier.length, 1, 'the verifier still ran')
            t.ok(!verifier[0]?.stdin.includes('PRA-01'),
                'without the failed persona')
            t.ok(fs.existsSync(path.join(sessionDir(ctx), 'verifier_01.md')),
                'the verifier report is written')
            t.equal(summaryOf(ctx).degraded, true, 'degraded: true')
        })
    })

test('all three personas failing in iteration 1 exits 1 with a summary',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, PERSONA_NAMES.map(p => ({
                match: PERSONA_MATCH[p],
                exitCode: 1
            })))
            t.equal(res.code, 1, 'exits 1')
            t.equal(res.stdout,
                path.join(sessionDir(ctx), 'README.md') + '\n',
                'stdout is the summary path')
            for (const p of PERSONA_NAMES) {
                t.equal(callsOf(ctx, p).length, 2, `${p} is retried`)
            }
            t.equal(ctx.fake.calls()
                .filter(c => c.stdin.includes(VERIFIER_MATCH)).length,
            0, 'the verifier never runs')
            t.ok(fs.existsSync(path.join(sessionDir(ctx), 'README.md')),
                'the session README.md exists')
            t.equal(summaryOf(ctx).degraded, true, 'degraded: true')
        })
    })

function findingIds (ctx:Ctx):string[] {
    return readLedger(ctx).findings.map(f => f.id).sort()
}

/** The auditor's first reply is `bad`; its retry files AUD-01 only. */
function auditorRetries (bad:Filed[]):FakeResponse[] {
    return [{
        match: [PERSONA_MATCH.auditor, RETRY_MATCH],
        stdout: turnReport({
            findings: [
                { id: 'AUD-01', severity: 'warning', title: 'bug' }
            ]
        })
    }, {
        match: PERSONA_MATCH.auditor,
        stdout: turnReport({ findings: bad })
    }]
}

test('more than maxFindings new findings triggers a retry', async t => {
    await withRepo(async ctx => {
        const res = await retrySession(ctx, auditorRetries([
            { id: 'AUD-01', severity: 'warning', title: 'a' },
            { id: 'AUD-02', severity: 'warning', title: 'b' }
        ]), { config: { ...ONE_ITERATION_CONFIG, maxFindings: 1 } })
        t.equal(res.code, 0, 'exits 0')
        t.equal(callsOf(ctx, 'auditor').length, 2, 'the auditor is retried')
        t.deepEqual(findingIds(ctx), ['AUD-01', 'PRA-01', 'RED-01'],
            'only the retry\'s findings are kept')
    })
})

test('a finding ID with the wrong prefix triggers a retry', async t => {
    await withRepo(async ctx => {
        const res = await retrySession(ctx, auditorRetries([
            { id: 'RED-02', severity: 'warning', title: 'a' }
        ]))
        t.equal(res.code, 0, 'exits 0')
        t.equal(callsOf(ctx, 'auditor').length, 2, 'the auditor is retried')
        t.deepEqual(findingIds(ctx), ['AUD-01', 'PRA-01', 'RED-01'],
            'only the retry\'s findings are kept')
    })
})

test('re-filing a confirmed ID triggers a retry', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig(CLAUDE_CONFIG)
        makeChanges(ctx.repo)
        const refile = turnReport({
            findings: [
                { id: 'AUD-01', severity: 'warning', title: 'again' }
            ]
        })
        // RED-01 is disputed, so an iteration 2 runs
        const responses = loopScenario([
            {
                personas: {
                    auditor: turnReport({
                        findings: [
                            { id: 'AUD-01', severity: 'warning', title: 'bug' }
                        ]
                    }),
                    'red-team': turnReport({
                        findings: [
                            { id: 'RED-01', severity: 'warning', title: 'x' }
                        ]
                    })
                },
                rulings: {
                    'AUD-01': CONFIRMED,
                    'RED-01': { ruling: 'refuted' }
                }
            },
            {
                personas: {
                    auditor: refile,
                    'red-team': turnReport({ defended: ['RED-01'] })
                },
                rulings: { 'RED-01': CONFIRMED }
            }
        ])
        // after the two verifier responses: the retry files nothing
        responses.splice(2, 0, {
            match: [PERSONA_MATCH.auditor, iterationMatch(2), RETRY_MATCH],
            stdout: turnReport({})
        })
        ctx.fake.setScenario({ responses })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        const second = callsOf(ctx, 'auditor')
            .filter(c => c.stdin.includes(iterationMatch(2)))
        t.equal(second.length, 2, 'the auditor is retried in iteration 2')
        const ledger = readLedger(ctx)
        t.deepEqual(ledger.findings.map(f => [f.id, f.status]),
            [['AUD-01', 'confirmed'], ['RED-01', 'confirmed']],
            'AUD-01 stays confirmed')
        t.equal(summaryOf(ctx).outcome, 'converged', 'converged')
    })
})

test('a verifier report missing a ruling for an open ID is retried',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [], {
                // PRA-01 is open but not ruled on
                rulings: { 'AUD-01': CONFIRMED, 'RED-01': CONFIRMED },
                verifier: [{
                    match: [VERIFIER_MATCH, RETRY_MATCH],
                    stdout: verifierReport(CONFIRM_ALL)
                }]
            })
            t.equal(res.code, 0, 'exits 0')
            const calls = ctx.fake.calls()
                .filter(c => c.stdin.includes(VERIFIER_MATCH))
            t.equal(calls.length, 2, 'the verifier is invoked twice')
            const statuses = Object.fromEntries(readLedger(ctx).findings
                .map(f => [f.id, f.status]))
            t.equal(statuses['PRA-01'], 'confirmed',
                'the retry\'s ruling is used')
            t.equal(summaryOf(ctx).outcome, 'converged', 'converged')
        })
    })

test('a confirmed ruling with no likelihood is retried', async t => {
    await withRepo(async ctx => {
        const bare = { ruling: 'confirmed' }
        const contrived = { ruling: 'confirmed', likelihood: 'contrived' }
        const res = await retrySession(ctx, [], {
            rulings: { 'AUD-01': bare, 'RED-01': bare, 'PRA-01': bare },
            verifier: [{
                match: [VERIFIER_MATCH, RETRY_MATCH],
                stdout: verifierReport({
                    'AUD-01': contrived,
                    'RED-01': contrived,
                    'PRA-01': contrived
                })
            }]
        })
        t.equal(res.code, 0, 'exits 0')
        const calls = ctx.fake.calls()
            .filter(c => c.stdin.includes(VERIFIER_MATCH))
        t.equal(calls.length, 2, 'the verifier is invoked twice')
        const findings = readLedger(ctx).findings as unknown as
            { status:string, likelihood:string }[]
        t.deepEqual(
            findings.map(f => [f.status, f.likelihood]),
            Array(3).fill(['confirmed', 'contrived']),
            'ledger.json has the retry\'s likelihood'
        )
        t.equal(summaryOf(ctx).verdict, 'APPROVE',
            'contrived warnings do not ask for changes')
    })
})

/** `report` with its body removed: frontmatter only, no sections. */
function withoutBody (report:string):string {
    const end = report.indexOf('\n---\n')
    return report.slice(0, end + '\n---\n'.length)
}

test('a persona finding with no body section triggers a retry',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [{
                match: [PERSONA_MATCH.auditor, RETRY_MATCH],
                stdout: turnReport({
                    findings: [
                        { id: 'AUD-01', severity: 'warning', title: 'bug' }
                    ]
                })
            }, {
                match: PERSONA_MATCH.auditor,
                stdout: withoutBody(turnReport({
                    findings: [
                        { id: 'AUD-01', severity: 'warning', title: 'bug' }
                    ]
                }))
            }])
            t.equal(res.code, 0, 'exits 0')
            t.equal(callsOf(ctx, 'auditor').length, 2,
                'the auditor is retried')
            t.equal(summaryOf(ctx).degraded, false, 'the retry is used')
        })
    })

test('a verifier ruling with no body section triggers a retry',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [], {
                rulings: CONFIRM_ALL,
                verifier: [{
                    match: [VERIFIER_MATCH, RETRY_MATCH],
                    stdout: verifierReport(CONFIRM_ALL)
                }, {
                    match: VERIFIER_MATCH,
                    stdout: withoutBody(verifierReport(CONFIRM_ALL))
                }]
            })
            t.equal(res.code, 0, 'exits 0')
            const calls = ctx.fake.calls()
                .filter(c => c.stdin.includes(VERIFIER_MATCH))
            t.equal(calls.length, 2, 'the verifier is invoked twice')
            t.equal(summaryOf(ctx).outcome, 'converged', 'converged')
        })
    })

/**
 * Relative link targets in a markdown file (anchors and URLs skipped),
 * resolved against the file's directory, with any `#fragment` removed.
 */
function relativeLinks (file:string):string[] {
    const text = fs.readFileSync(file, 'utf8')
    const targets = [...text.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1])
    return targets
        .filter(t => !t.startsWith('#') && !/^[a-z]+:/i.test(t))
        .map(t => path.resolve(path.dirname(file), t.split('#')[0]))
}

function reviewerDirs (ctx:Ctx):string[] {
    return fs.readdirSync(sessionDir(ctx))
        .filter(name => /^reviewer_\d+$/.test(name))
        .map(name => path.join(sessionDir(ctx), name))
}

test('every reviewer_NN has a README.md whose links resolve',
    async t => {
        await withRepo(async ctx => {
            const res = await loopSession(ctx, DISPUTE_AUD_01)
            t.equal(res.code, 0, 'exits 0')
            const dirs = reviewerDirs(ctx)
            t.equal(dirs.length, 2, 'two reviewer directories')
            for (const dir of dirs) {
                const index = path.join(dir, 'README.md')
                t.ok(fs.existsSync(index), `${path.basename(dir)} index`)
                if (!fs.existsSync(index)) continue
                const links = relativeLinks(index)
                const reports = fs.readdirSync(dir)
                    .filter(name => name !== 'README.md')
                    .map(name => path.join(dir, name))
                for (const report of reports) {
                    t.ok(links.includes(report),
                        `links ${path.basename(report)}`)
                }
                for (const link of links) {
                    t.ok(fs.existsSync(link), `${link} exists`)
                }
            }
        })
    })

test('a failed persona is in the reviewer index, links still resolve',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [{
                match: PERSONA_MATCH.pragmatist,
                exitCode: 1
            }], { rulings: { 'AUD-01': CONFIRMED, 'RED-01': CONFIRMED } })
            t.equal(res.code, 0, 'exits 0')
            const index = path.join(sessionDir(ctx), 'reviewer_01',
                'README.md')
            t.ok(fs.existsSync(index), 'index exists')
            if (!fs.existsSync(index)) return
            const links = relativeLinks(index)
            t.equal(links.length, 2, 'links the two reports written')
            for (const link of links) {
                t.ok(fs.existsSync(link), `${link} exists`)
            }
        })
    })

test('every link in the session README resolves; all reports are linked',
    async t => {
        await withRepo(async ctx => {
            const res = await loopSession(ctx, DISPUTE_AUD_01)
            t.equal(res.code, 0, 'exits 0')
            const summary = path.join(sessionDir(ctx), 'README.md')
            const links = relativeLinks(summary)
            for (const link of links) {
                t.ok(fs.existsSync(link), `${link} exists`)
            }
            const expected = [
                ...reviewerDirs(ctx).map(d => path.join(d, 'README.md')),
                ...fs.readdirSync(sessionDir(ctx))
                    .filter(name => /^verifier_\d+\.md$/.test(name))
                    .map(name => path.join(sessionDir(ctx), name)),
            ]
            t.equal(expected.length, 4, 'two indexes, two verifier reports')
            for (const file of expected) {
                t.ok(links.includes(file),
                    `links ${path.relative(sessionDir(ctx), file)}`)
            }
        })
    })

test('a verifier abort leaves no dangling link in the session README',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [], {
                verifier: [{ match: VERIFIER_MATCH, exitCode: 1 }]
            })
            t.equal(res.code, 1, 'exits 1')
            t.equal(summaryOf(ctx).outcome, 'aborted', 'aborted')
            const summary = path.join(sessionDir(ctx), 'README.md')
            const links = relativeLinks(summary)
            t.ok(links.includes(path.join(sessionDir(ctx), 'reviewer_01',
                'README.md')), 'links the reviewer index')
            for (const link of links) {
                t.ok(fs.existsSync(link), `${link} exists`)
            }
        })
    })

/**
 * A finding's section body in a report: the lines after its `## <ID>`
 * heading, up to the next `## ` heading, trimmed.
 */
function sectionBody (file:string, id:string):string {
    const lines = fs.readFileSync(file, 'utf8').split('\n')
    const start = lines.findIndex(l => l.startsWith(`## ${id}`))
    if (start === -1) throw new Error(`no ${id} section in ${file}`)
    const rest = lines.slice(start + 1)
    const end = rest.findIndex(l => l.startsWith('## '))
    return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim()
}

const RICH_DETAIL = [
    'The loop reads `items[i + 1]` when `i` is the last index.',
    '',
    '```ts',
    'for (let i = 0; i <= items.length; i++) use(items[i])',
    '```',
    '',
    '**Fix:** stop at `i < items.length`.',
].join('\n')

const RICH_EVIDENCE = [
    'Confirmed at `src/a.ts:1`: with `items = [1]` the loop reads',
    '`items[1]`, which is `undefined`.',
    '',
    '- path: `use(undefined)` throws',
].join('\n')

test('a confirmed finding\'s persona and verifier sections are copied ' +
    'verbatim', async t => {
    await withRepo(async ctx => {
        const auditor = [
            '---',
            yaml.dump({
                verdict: 'conditional',
                findings: [{
                    id: 'AUD-01',
                    severity: 'warning',
                    title: 'off by one',
                    file: 'src/a.ts',
                    line: 1
                }],
                defended: [],
                withdrawn: [],
            }).trim(),
            '---',
            '',
            '## AUD-01: off by one',
            '',
            RICH_DETAIL,
            '',
        ].join('\n')
        const verifier = [
            '---',
            yaml.dump({
                rulings: {
                    'AUD-01': CONFIRMED_CRITICAL,
                    'RED-01': CONFIRMED,
                    'PRA-01': CONFIRMED,
                }
            }).trim(),
            '---',
            '',
            '## AUD-01',
            '',
            RICH_EVIDENCE,
            '',
            '## RED-01',
            '',
            'Evidence for RED-01.',
            '',
            '## PRA-01',
            '',
            'Evidence for PRA-01.',
            '',
        ].join('\n')
        const res = await retrySession(ctx, [
            { match: PERSONA_MATCH.auditor, stdout: auditor },
        ], { verifier: [{ match: VERIFIER_MATCH, stdout: verifier }] })
        t.equal(res.code, 0, 'exits 0')
        const dir = sessionDir(ctx)
        const summary = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')
        const detail = sectionBody(
            path.join(dir, 'reviewer_01', 'auditor.md'), 'AUD-01')
        const evidence = sectionBody(path.join(dir, 'verifier_01.md'),
            'AUD-01')
        t.equal(detail, RICH_DETAIL, 'the report keeps the detail')
        t.equal(evidence, RICH_EVIDENCE, 'the report keeps the evidence')
        t.ok(summary.includes(detail), 'persona section in the summary')
        t.ok(summary.includes(evidence), 'verifier section in the summary')
        for (const id of ['RED-01', 'PRA-01']) {
            t.ok(summary.includes(sectionBody(
                path.join(dir, 'verifier_01.md'), id)),
            `${id} evidence in the summary`)
        }
    })
})

test('a defended, then confirmed finding has its filing and the ' +
    'confirming evidence verbatim', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, DISPUTE_AUD_01)
        t.equal(res.code, 0, 'exits 0')
        const dir = sessionDir(ctx)
        const summary = fs.readFileSync(path.join(dir, 'README.md'), 'utf8')
        t.ok(summary.includes(sectionBody(
            path.join(dir, 'reviewer_01', 'auditor.md'), 'AUD-01')),
        'the filed section')
        t.ok(summary.includes(sectionBody(
            path.join(dir, 'verifier_02.md'), 'AUD-01')),
        'the confirming section')
    })
})

test('summary counts match the final statuses in ledger.json', async t => {
    for (const turns of [DISPUTE_AUD_01, alwaysDisputed(4)]) {
        await withRepo(async ctx => {
            const res = await loopSession(ctx, turns)
            t.equal(res.code, 0, 'exits 0')
            const counts:Record<string, number> = {
                confirmed: 0,
                refuted: 0,
                unproven: 0,
                withdrawn: 0,
                unresolved: 0,
                unruled: 0,
            }
            for (const f of readLedger(ctx).findings) counts[f.status] += 1
            t.deepEqual(summaryOf(ctx).counts, counts, 'counts')
        })
    }
})

test('summary frontmatter has every key with session values', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, DISPUTE_AUD_01)
        t.equal(res.code, 0, 'exits 0')
        const s = summaryOf(ctx)
        t.deepEqual(Object.keys(s).sort(), [
            'base', 'budget', 'counts', 'degraded', 'input', 'iterations',
            'mode', 'outcome', 'ref', 'roles', 'scope', 'verdict',
        ], 'exactly the spec keys')
        t.equal(s.scope, '.', 'scope')
        t.equal(s.ref, null, 'no ref given')
        t.equal(s.base, ctx.repo.git('rev-parse', 'HEAD').trim(), 'base')
        t.equal(s.mode, 'diff', 'mode')
        t.equal(s.input, 'inline', 'input')
        t.equal(s.budget, 3, 'budget')
        t.equal(s.iterations, 2, 'iterations')
        t.equal(s.outcome, 'converged', 'outcome')
        t.equal(s.verdict, 'CHANGES', 'verdict')
        t.equal(s.degraded, false, 'degraded')
        t.deepEqual(s.roles, {
            reviewer: { harness: 'claude', model: 'fake-reviewer' },
            verifier: { harness: 'claude', model: 'fake-verifier' },
            reporter: { harness: 'claude', model: 'fake-verifier' },
        }, 'roles, reporter defaulting to the verifier')
    })
})

const CHANGED_FILES = ['staged.txt', 'unstaged.txt', 'untracked.txt']
const CHANGE_MARKERS = ['STAGED_CHANGE', 'UNSTAGED_CHANGE', 'UNTRACKED_CHANGE']

test('input over maxChars sends a manifest of paths, not contents',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig({ ...ONE_ITERATION_CONFIG, maxChars: 50 })
            makeChanges(ctx.repo)
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx)
            t.equal(res.code, 0, 'exits 0')
            t.equal(summaryFromStdout(res).input, 'manifest',
                'summary input is manifest')
            const calls = reviewCalls(ctx)
            t.equal(calls.length, 4, 'three personas and the verifier')
            for (const call of calls) {
                for (const file of CHANGED_FILES) {
                    t.ok(call.stdin.includes(file), `path ${file}`)
                }
                for (const marker of CHANGE_MARKERS) {
                    t.ok(!call.stdin.includes(marker), `no ${marker}`)
                }
            }
        })
    })

/** A diff-stat row: lines added, lines removed, and the path. */
function hasStatRow (stdin:string, file:string):boolean {
    return stdin.split('\n').some(l => /^(\d+|-)\t(\d+|-)\t/.test(l) &&
        l.endsWith(`\t${file}`))
}

test('the diff-mode manifest carries a diff stat row per file', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig({ ...ONE_ITERATION_CONFIG, maxChars: 50 })
        makeChanges(ctx.repo)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        for (const call of reviewCalls(ctx)) {
            for (const file of CHANGED_FILES) {
                t.ok(hasStatRow(call.stdin, file), `stat row for ${file}`)
            }
        }
    })
})

test('full-mode input over maxChars lists the files, no contents or stat',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.write('src/a.ts', 'TRACKED_A\n')
            ctx.repo.write('lib/b.md', 'TRACKED_B\n')
            cleanTree(ctx.repo, { ...ONE_ITERATION_CONFIG, maxChars: 20 })
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx)
            t.equal(res.code, 0, 'exits 0')
            const summary = summaryFromStdout(res)
            t.equal(summary.mode, 'full', 'summary mode is full')
            t.equal(summary.input, 'manifest', 'summary input is manifest')
            const calls = reviewCalls(ctx)
            t.equal(calls.length, 4, 'three personas and the verifier')
            for (const call of calls) {
                for (const file of ['src/a.ts', 'lib/b.md']) {
                    t.ok(call.stdin.includes(file), `path ${file}`)
                    t.ok(!hasStatRow(call.stdin, file), `no stat ${file}`)
                }
                t.ok(!call.stdin.includes('TRACKED_A'), 'no TRACKED_A')
                t.ok(!call.stdin.includes('TRACKED_B'), 'no TRACKED_B')
            }
        })
    })

test('input under maxChars is inline in the summary frontmatter',
    async t => {
        await withRepo(async ctx => {
            const res = await session(ctx)
            t.equal(res.code, 0, 'exits 0')
            t.equal(summaryFromStdout(res).input, 'inline',
                'summary input is inline')
            for (const call of reviewCalls(ctx)) {
                t.ok(call.stdin.includes('STAGED_CHANGE'), 'contents inline')
            }
        })
    })

test('a verifier that fails twice aborts; its findings are unruled',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [], {
                verifier: [{ match: VERIFIER_MATCH, exitCode: 1 }]
            })
            t.equal(res.code, 1, 'exits 1')
            const summaryPath = path.join(sessionDir(ctx), 'README.md')
            t.equal(res.stdout, summaryPath + '\n',
                'stdout is the summary path')
            t.equal(ctx.fake.calls()
                .filter(c => c.stdin.includes(VERIFIER_MATCH)).length,
            2, 'the verifier is retried once')
            t.equal(summaryOf(ctx).outcome, 'aborted', 'outcome: aborted')
            const statuses = Object.fromEntries(readLedger(ctx).findings
                .map(f => [f.id, f.status]))
            t.deepEqual(statuses, {
                'AUD-01': 'unruled',
                'RED-01': 'unruled',
                'PRA-01': 'unruled'
            }, 'every finding of the iteration is unruled')
        })
    })

const REPORTER_MODEL = 'fake-reporter'

/**
 * A session whose personas all hang, interrupted with SIGINT once every
 * persona (and its descendant) is running. `scenario` responses come
 * before the hanging ones.
 */
async function interruptedSession (
    ctx:Ctx,
    o:{
        config?:Record<string, unknown>;
        responses?:FakeResponse[];
        /** How many hung fakes to wait for (each logs two pids). */
        hung?:number;
    } = {}
):Promise<RunResult> {
    ctx.repo.writeConfig(o.config ?? {
        ...ONE_ITERATION_CONFIG,
        reporter: { harness: 'claude', model: REPORTER_MODEL }
    })
    makeChanges(ctx.repo)
    ctx.fake.setScenario({
        responses: [
            ...(o.responses ?? []),
            ...PERSONA_NAMES.map(p => ({ match: PERSONA_MATCH[p], hang: true }))
        ]
    })
    let pid:number|undefined
    const done = runCli([], {
        cwd: ctx.repo.dir,
        path: ctx.fake.path,
        env: ctx.fake.env,
        onSpawn: p => { pid = p }
    })
    const want = (o.hung ?? 3) * 2
    const deadline = Date.now() + 20_000
    while (ctx.fake.hungPids().length < want && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    if (pid !== undefined) process.kill(pid, 'SIGINT')
    return done
}

async function waitForExit (pids:number[]):Promise<number[]> {
    // SIGKILL is immediate, but reaping an orphan is not
    const deadline = Date.now() + 2000
    while (pids.some(isAlive) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    return pids.filter(isAlive)
}

test('SIGINT while personas hang exits 130 and kills every child',
    async t => {
        await withRepo(async ctx => {
            const res = await interruptedSession(ctx)
            t.equal(res.code, 130, 'exits 130')
            t.equal(res.stdout,
                path.join(sessionDir(ctx), 'README.md') + '\n',
                'stdout is the summary path')
            const pids = ctx.fake.hungPids()
            t.equal(pids.length, 6, 'three hung fakes and descendants')
            t.deepEqual(await waitForExit(pids), [], 'no process is left')
        })
    })

test('after SIGINT the outcome is interrupted and no reporter runs',
    async t => {
        await withRepo(async ctx => {
            const res = await interruptedSession(ctx)
            t.equal(res.code, 130, 'exits 130')
            t.equal(summaryOf(ctx).outcome, 'interrupted',
                'outcome: interrupted')
            const calls = ctx.fake.calls()
            t.equal(calls.length, 3, 'only the three personas were invoked')
            t.ok(calls.every(c => {
                return flagValue(c.argv, '--model') !== REPORTER_MODEL
            }), 'the reporter model was never invoked')
        })
    })

test('SIGINT during iteration 2 keeps iteration 1\'s rulings',
    async t => {
        await withRepo(async ctx => {
            const first = DISPUTE_AUD_01[0]
            const res = await interruptedSession(ctx, {
                config: CLAUDE_CONFIG,
                responses: [
                    {
                        match: [VERIFIER_MATCH, iterationMatch(1)],
                        stdout: verifierReport(first.rulings)
                    },
                    ...PERSONA_NAMES.map(p => ({
                        match: [PERSONA_MATCH[p], iterationMatch(1)],
                        stdout: first.personas?.[p] ?? ''
                    }))
                ]
            })
            t.equal(res.code, 130, 'exits 130')
            t.equal(callsByIteration(ctx).length, 1,
                'one verifier pass ran')
            t.equal(ctx.fake.calls()
                .filter(c => c.stdin.includes(iterationMatch(2))).length,
            3, 'iteration 2 had started')
            const ledger = JSON.parse(fs.readFileSync(
                path.join(sessionDir(ctx), 'ledger.json'), 'utf8')
            ) as { findings:{ id:string, rulings:unknown[] }[] }
            const rulings = Object.fromEntries(ledger.findings
                .map(f => [f.id, f.rulings]))
            t.deepEqual(rulings, {
                'AUD-01': [{ iteration: 1, ruling: 'refuted' }],
                'RED-01': [{ iteration: 1, ...CONFIRMED }],
                'PRA-01': [{ iteration: 1, ...CONFIRMED }]
            }, 'iteration 1 rulings are kept')
            t.equal(summaryOf(ctx).outcome, 'interrupted',
                'outcome: interrupted')
        })
    })

test('no reporter config: the verifier role reports once', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig(validConfig({
            budget: 1,
            reviewer: { harness: 'claude', model: 'fake-reviewer' },
            verifier: { harness: 'codex', model: 'fake-verifier' }
        }))
        makeChanges(ctx.repo)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        const calls = reporterCalls(ctx)
        t.equal(calls.length, 1, 'the reporter runs once')
        t.equal(calls[0]?.harness, 'codex', 'on the verifier harness')
        t.equal(flagValue(calls[0]?.argv ?? [], '--model'), 'fake-verifier',
            'with the verifier model')
        const ids = readLedger(ctx).findings.map(f => f.id)
        t.equal(ids.length, 3, 'the ledger has findings')
        for (const id of ids) {
            t.ok(calls[0]?.stdin.includes(id), `stdin names ${id}`)
        }
    })
})

test('a configured reporter runs on its own harness and model', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig(validConfig({
            budget: 1,
            reviewer: { harness: 'claude', model: 'fake-reviewer' },
            verifier: { harness: 'claude', model: 'fake-verifier' },
            reporter: { harness: 'pi', model: REPORTER_MODEL }
        }))
        makeChanges(ctx.repo)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        const calls = reporterCalls(ctx)
        t.equal(calls.length, 1, 'the reporter runs once')
        t.equal(calls[0]?.harness, 'pi', 'on the reporter harness')
        t.equal(flagValue(calls[0]?.argv ?? [], '--model'), REPORTER_MODEL,
            'with the reporter model')
        t.ok(reviewCalls(ctx).every(c => c.harness === 'claude'),
            'personas and verifier stay on their roles')
    })
})

test('an Overview naming an unknown ID is retried once', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
        makeChanges(ctx.repo)
        ctx.fake.setScenario({
            responses: [
                {
                    match: [REPORTER_MATCH, RETRY_MATCH],
                    stdout: 'RETRIED_OVERVIEW: fix AUD-01 first.'
                },
                reporterResponse('Fix AUD-01, then AUD-99.'),
                ...cannedScenario()
            ]
        })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        const calls = reporterCalls(ctx)
        t.equal(calls.length, 2, 'the reporter is invoked twice')
        const [first, second] = calls.map(c => c.stdin)
        t.ok(!first?.includes(RETRY_MATCH), 'the first prompt is plain')
        t.ok(second?.startsWith(first ?? '\0'),
            'the retry repeats the original prompt')
        t.ok(second?.includes('AUD-99', (first ?? '').length),
            'the appended error names the unknown ID')
        const summary = fs.readFileSync(res.stdout.trim(), 'utf8')
        t.ok(summary.includes('RETRIED_OVERVIEW'),
            'the retried Overview is used')
    })
})

test('a reporter failing twice leaves a summary without it', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
        makeChanges(ctx.repo)
        ctx.fake.setScenario({
            responses: [
                {
                    match: REPORTER_MATCH,
                    stdout: 'FAILED_OVERVIEW: AUD-01 matters.',
                    exitCode: 1
                },
                ...cannedScenario()
            ]
        })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        t.equal(reporterCalls(ctx).length, 2, 'the reporter is retried')
        const summaryPath = path.join(sessionDir(ctx), 'README.md')
        t.equal(res.stdout, summaryPath + '\n', 'stdout is the summary path')
        t.ok(fs.existsSync(summaryPath), 'the session README.md exists')
        const summary = fs.readFileSync(summaryPath, 'utf8')
        t.ok(!summary.includes('FAILED_OVERVIEW'),
            'the failed reporter output is absent')
    })
})

test('the reporter Overview is in the session README.md', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        t.equal(reporterCalls(ctx).length, 1, 'the reporter runs once')
        const summary = fs.readFileSync(res.stdout.trim(), 'utf8')
        t.ok(summary.includes(CANNED_OVERVIEW), 'the Overview is copied')
    })
})

// Progress lines on stderr. Tests pipe stderr, so these are plain mode.

function stderrLines (res:RunResult):string[] {
    return res.stderr.split('\n').filter(Boolean)
}

test('a diff session prints its file count and diff mode', async t => {
    await withRepo(async ctx => {
        const res = await session(ctx)
        t.equal(res.code, 0, 'exits 0')
        // staged, unstaged, and untracked; the config is committed
        t.equal(stderrLines(res)[0],
            '[adversary] reviewing 3 files (diff mode)',
            'the first line is the input line')
    })
})

test('a full-mode session prints its file count and full mode', async t => {
    await withRepo(async ctx => {
        ctx.repo.write('src/a.ts', 'TRACKED_A\n')
        ctx.repo.write('src/b.ts', 'TRACKED_B\n')
        ctx.repo.write('lib/c.md', 'TRACKED_C\n')
        cleanTree(ctx.repo)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx, ['src'])
        t.equal(res.code, 0, 'exits 0')
        t.equal(stderrLines(res)[0],
            '[adversary] reviewing 2 files (full mode)',
            'the first line is the input line')
    })
})

test('a manifest session prints its file count and manifest', async t => {
    await withRepo(async ctx => {
        ctx.repo.writeConfig({ ...ONE_ITERATION_CONFIG, maxChars: 50 })
        makeChanges(ctx.repo)
        ctx.fake.setScenario({ responses: cannedScenario() })
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
        t.equal(stderrLines(res)[0],
            '[adversary] reviewing 3 files (manifest)',
            'the first line is the input line')
    })
})

test('each iteration prints iteration N/M before its personas start',
    async t => {
        await withRepo(async ctx => {
            // the config budget is 3; --budget makes it 2
            const res = await loopSession(ctx, alwaysDisputed(3),
                ['--budget', '2'])
            t.equal(res.code, 0, 'exits 0')
            const lines = stderrLines(res)
            const marks = lines.filter(l => /^\[adversary\] iteration /.test(l))
            t.deepEqual(marks, [
                '[adversary] iteration 1/2',
                '[adversary] iteration 2/2'
            ], 'one line per iteration, against the effective budget')
            marks.forEach((mark, i) => {
                const at = lines.indexOf(mark)
                const next = i + 1 < marks.length ?
                    lines.indexOf(marks[i + 1]) :
                    lines.length
                const starts = lines.slice(at, next).filter(l => {
                    return PERSONA_NAMES.some(p => {
                        return l.startsWith(`[adversary] ${p} started`)
                    })
                })
                t.equal(starts.length, 3,
                    `iteration ${i + 1}: three persona starts follow it`)
            })
            const firstStart = lines.findIndex(l => / started /.test(l))
            t.ok(lines.indexOf(marks[0]) < firstStart,
                'iteration 1 comes before any role starts')
        })
    })

/** The one stderr line that starts with `[adversary] <prefix>`. */
function lineFor (t:Test, lines:string[], prefix:string):string {
    const found = lines.filter(l => l.startsWith(`[adversary] ${prefix}`))
    t.equal(found.length, 1, `one "${prefix}" line`)
    return found[0] ?? ''
}

test('each role prints a start line and a finish line with its result',
    async t => {
        await withRepo(async ctx => {
            ctx.repo.writeConfig({
                ...ONE_ITERATION_CONFIG,
                reviewer: {
                    harness: 'claude',
                    model: 'fake-reviewer',
                    effort: 'high'
                }
            })
            makeChanges(ctx.repo)
            ctx.fake.setScenario({ responses: cannedScenario() })
            const res = await run(ctx)
            t.equal(res.code, 0, 'exits 0')
            const lines = stderrLines(res)
            for (const p of PERSONA_NAMES) {
                t.equal(lineFor(t, lines, `${p} started`),
                    `[adversary] ${p} started (claude, fake-reviewer, high)`,
                    `${p}: start line with harness, model, effort`)
                t.ok(/^\[adversary\] \S+ finished in [^:]+: 1 finding$/
                    .test(lineFor(t, lines, `${p} finished`)),
                    `${p}: finish line has the finding count`)
            }
            t.equal(lineFor(t, lines, 'verifier started'),
                '[adversary] verifier started (claude, fake-verifier)',
                'verifier: start line without effort')
            const verifier = lineFor(t, lines, 'verifier finished')
            t.ok(verifier.endsWith(': 2 confirmed, 1 refuted, 0 unproven'),
                'verifier: finish line has the ruling counts')
            t.equal(lineFor(t, lines, 'reporter started'),
                '[adversary] reporter started (claude, fake-verifier)',
                'reporter: start line')
        })
    })

test('a persona with no findings finishes with 0 findings', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, [{
            personas: { auditor: turnReport({}) },
            rulings: {}
        }])
        t.equal(res.code, 0, 'exits 0')
        t.ok(/: 0 findings$/.test(lineFor(t, stderrLines(res),
            'auditor finished')), 'plural for zero')
    })
})

test('a rejected report prints a retrying line with its error', async t => {
    await withRepo(async ctx => {
        const res = await retrySession(ctx, [{
            match: [PERSONA_MATCH.auditor, RETRY_MATCH],
            stdout: turnReport({
                findings: [{ id: 'AUD-01', severity: 'warning', title: 'b' }]
            })
        }, {
            match: PERSONA_MATCH.auditor,
            stdout: 'not a report at all'
        }])
        t.equal(res.code, 0, 'exits 0')
        const retry = callsOf(ctx, 'auditor')[1]?.stdin ?? ''
        // the error the retry prompt carries
        const error = retry.match(/^Error: (.*)$/m)?.[1] ?? '\0'
        const lines = stderrLines(res)
        const rejected = lineFor(t, lines, 'auditor rejected')
        t.equal(rejected, `[adversary] auditor rejected, retrying: ${error}`,
            'the line carries the rejection error')
        const finished = lineFor(t, lines, 'auditor finished')
        t.ok(/: 1 finding$/.test(finished), 'one finish line, for the retry')
        t.ok(lines.indexOf(rejected) < lines.indexOf(finished),
            'rejected comes before finished')
    })
})

test('after each verifier ruling a tally line prints', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, [
            ...DISPUTE_AUD_01.slice(0, 1),
            {
                personas: {
                    auditor: turnReport({ defended: ['AUD-01'] }),
                    pragmatist: turnReport({
                        findings: [
                            { id: 'PRA-02', severity: 'info', title: 'nit' }
                        ]
                    })
                },
                rulings: {
                    'AUD-01': { ruling: 'unproven' },
                    'PRA-02': CONFIRMED
                }
            }
        ], ['--budget', '2'])
        t.equal(res.code, 0, 'exits 0')
        const lines = stderrLines(res)
        const tallies = lines
            .filter(l => l.startsWith('[adversary] verifier: '))
        t.deepEqual(tallies, [
            '[adversary] verifier: 2 confirmed, 1 refuted, 0 unproven',
            '[adversary] verifier: 1 confirmed, 0 refuted, 1 unproven'
        ], 'one tally per iteration, from that iteration\'s rulings')
        const marks = lines.filter(l => /^\[adversary\] iteration /.test(l))
        t.ok(lines.indexOf(tallies[0]) < lines.indexOf(marks[1]),
            'the first tally comes before iteration 2 starts')
    })
})

test('a converged session prints converged after iteration N/M',
    async t => {
        await withRepo(async ctx => {
            const res = await loopSession(ctx, DISPUTE_AUD_01)
            t.equal(res.code, 0, 'exits 0')
            const lines = stderrLines(res)
            const end = lineFor(t, lines, 'converged')
            t.equal(end, '[adversary] converged after iteration 2/3',
                'the iteration it converged in, against the budget')
            t.ok(lines.indexOf(end) < lines.indexOf(
                lineFor(t, lines, 'reporter started')),
            'the outcome comes before the reporter starts')
        })
    })

test('a budget-exhausted session prints its unresolved count', async t => {
    await withRepo(async ctx => {
        const res = await loopSession(ctx, alwaysDisputed(3),
            ['--budget', '2'])
        t.equal(res.code, 0, 'exits 0')
        t.equal(lineFor(t, stderrLines(res), 'budget exhausted'),
            '[adversary] budget exhausted after iteration 2/2 (2 unresolved)',
            'the effective budget and the unresolved findings')
        t.equal(stderrLines(res).filter(l => /converged/.test(l)).length, 0,
            'no converged line')
    })
})

test('a verifier abort prints why the loop stopped', async t => {
    await withRepo(async ctx => {
        const res = await retrySession(ctx, [], {
            verifier: [{ match: VERIFIER_MATCH, exitCode: 1 }]
        })
        t.equal(res.code, 1, 'exits 1')
        const lines = stderrLines(res)
        const end = lineFor(t, lines, 'aborted')
        t.equal(end,
            '[adversary] aborted after iteration 1/1: verifier failed',
            'the iteration it aborted in and why')
        t.ok(lines.indexOf(end) < lines.indexOf(
            lineFor(t, lines, 'reporter started')),
        'the outcome comes before the reporter starts')
    })
})

test('a session where every persona fails prints why it stopped',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, PERSONA_NAMES.map(p => ({
                match: PERSONA_MATCH[p],
                exitCode: 1
            })))
            t.equal(res.code, 1, 'exits 1')
            t.equal(lineFor(t, stderrLines(res), 'aborted'),
                '[adversary] aborted after iteration 1/1: ' +
                    'every persona failed',
                'the iteration it aborted in and why')
        })
    })

test('finish lines use the 45s / 3m 05s / 1h 02m elapsed format',
    async t => {
        await withRepo(async ctx => {
            const res = await session(ctx)
            t.equal(res.code, 0, 'exits 0')
            const finished = stderrLines(res)
                .filter(l => / finished in /.test(l))
            t.equal(finished.length, 5, 'four roles and the reporter')
            for (const line of finished) {
                t.ok(/ finished in (\d+s|\d+m \d\ds|\d+h \d\dm): /.test(line),
                    `elapsed format: ${line}`)
            }
        })
    })

// Activity lines from harness event streams.

/**
 * A one-iteration session with every role on codex. Reports come only
 * from the last-message file; each response's stream carries its
 * `events` and a final message that is not a report. The auditor runs
 * two commands, with reasoning and model text between them.
 */
async function codexActivitySession (
    ctx:Ctx,
    args:string[] = [],
    budget = 1
):Promise<RunResult> {
    ctx.repo.writeConfig({ ...effortConfig('codex'), budget })
    makeChanges(ctx.repo)
    ctx.fake.setScenario({
        responses: cannedScenario().map(r => ({
            ...r,
            lastMessage: r.stdout,
            stdout: 'CODEX_STREAM_FINAL_TEXT',
            events: r.match === PERSONA_MATCH.auditor ?
                [
                    { reasoning: 'CODEX_REASONING_TEXT' },
                    { command: '/bin/zsh -lc \'cat src/server/upload.ts\'' },
                    { text: 'CODEX_MODEL_TEXT' },
                    { command: 'rg -n sessionId src/' },
                ] :
                []
        }))
    })
    return run(ctx, args)
}

test('a codex session prints one activity line per tool call', async t => {
    await withRepo(async ctx => {
        const res = await codexActivitySession(ctx)
        t.equal(res.code, 0, 'exits 0')
        const lines = stderrLines(res)
        const activity = lines.filter(l => /^\[adversary\] [a-z-]+: /.test(l))
            .filter(l => !l.startsWith('[adversary] verifier: '))
        t.deepEqual(activity, [
            '[adversary] auditor: read src/server/upload.ts',
            '[adversary] auditor: grep "sessionId" src/',
        ], 'the auditor\'s two tool calls, labelled with its role')
        const start = lines.indexOf(
            '[adversary] auditor started (codex, fake-reviewer)')
        const finish = lines.findIndex(l => {
            return l.startsWith('[adversary] auditor finished')
        })
        const at = lines.indexOf(activity[0] ?? '')
        t.ok(start !== -1 && start < at && at < finish,
            'activity comes between the role\'s start and finish')
    })
})

test('no model or reasoning text from a stream reaches stderr',
    async t => {
        await withRepo(async ctx => {
            const res = await codexActivitySession(ctx)
            t.equal(res.code, 0, 'exits 0')
            for (const text of [
                'CODEX_REASONING_TEXT',
                'CODEX_MODEL_TEXT',
                'CODEX_STREAM_FINAL_TEXT'
            ]) {
                t.ok(!res.stderr.includes(text), `${text} not printed`)
            }
        })
    })

test('a codex report comes from the last-message file, not the stream',
    async t => {
        await withRepo(async ctx => {
            const res = await codexActivitySession(ctx)
            t.equal(res.code, 0, 'exits 0')
            const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
            const a = frontmatter(path.join(dir, 'reviewer_01',
                'auditor.md'))
            t.equal(a.persona, 'auditor', 'persona report from the file')
            const v = frontmatter(path.join(dir, 'verifier_01.md'))
            t.deepEqual(Object.keys(v.rulings as object).sort(),
                ['AUD-01', 'PRA-01', 'RED-01'],
                'verifier report from the file')
        })
    })

test('--debug stdout.txt holds the raw codex JSONL stream', async t => {
    await withRepo(async ctx => {
        const res = await codexActivitySession(ctx, ['--debug'])
        t.equal(res.code, 0, 'exits 0')
        const debugDir = path.join(ctx.repo.dir, '.scratch', 'review_01',
            'debug')
        const name = fs.readdirSync(debugDir)
            .find(n => /^\d+-auditor\.stdout\.txt$/.test(n))
        t.ok(name, 'an auditor stdout file')
        const raw = fs.readFileSync(path.join(debugDir, name ?? ''), 'utf8')
        const lines = raw.split('\n').filter(Boolean)
        const events = lines.map(l => JSON.parse(l) as { type:string })
        t.equal(events[0]?.type, 'thread.started', 'starts the stream')
        t.equal(events[events.length - 1]?.type, 'turn.completed',
            'ends the stream')
        t.ok(raw.includes('CODEX_REASONING_TEXT'),
            'reasoning kept in the raw stream')
        t.ok(raw.includes('rg -n sessionId src/'), 'commands kept')
    })
})

// --quiet: milestones only.

test('--quiet prints no activity lines', async t => {
    await withRepo(async ctx => {
        const res = await codexActivitySession(ctx, ['--quiet'])
        t.equal(res.code, 0, 'exits 0')
        const activity = stderrLines(res)
            .filter(l => /^\[adversary\] [a-z-]+: /.test(l))
            .filter(l => !l.startsWith('[adversary] verifier: '))
        t.deepEqual(activity, [], 'no activity lines')
    })
})

test('--quiet still prints every milestone line', async t => {
    await withRepo(async ctx => {
        const res = await codexActivitySession(ctx, ['--quiet'])
        t.equal(res.code, 0, 'exits 0')
        const lines = stderrLines(res)
        t.equal(lineFor(t, lines, 'iteration'),
            '[adversary] iteration 1/1', 'the iteration line')
        for (const role of [...PERSONA_NAMES, 'verifier', 'reporter']) {
            t.equal(lineFor(t, lines, `${role} started`),
                `[adversary] ${role} started (codex, ` +
                    (role === 'verifier' || role === 'reporter' ?
                        'fake-verifier' :
                        'fake-reviewer') + ')',
                `${role}: start line`)
            t.ok(lineFor(t, lines, `${role} finished`)
                .startsWith(`[adversary] ${role} finished in `),
            `${role}: finish line`)
        }
        t.equal(lineFor(t, lines, 'verifier: '),
            '[adversary] verifier: 2 confirmed, 1 refuted, 0 unproven',
            'the verifier tally')
        t.equal(lineFor(t, lines, 'budget exhausted'),
            '[adversary] budget exhausted after iteration 1/1 (1 unresolved)',
            'the outcome line')
    })
})

test('--quiet leaves stdout carrying only the summary path',
    async t => {
        await withRepo(async ctx => {
            const res = await codexActivitySession(ctx, ['--quiet'])
            t.equal(res.code, 0, 'exits 0')
            t.equal(res.stdout, path.join(ctx.repo.dir, '.scratch',
                'review_01', 'README.md') + '\n', 'one line: the summary path')
        })
    })

for (const args of [
    ['--quiet', '--budget', '1', '--debug'],
    ['--debug', '--quiet', '--budget=1'],
    ['--budget', '1', '--debug', '--quiet'],
]) {
    test(`${args.join(' ')} is quiet, budgeted, and debugged`,
        async t => {
            await withRepo(async ctx => {
                // the config budget is 3; --budget makes it 1
                const res = await codexActivitySession(ctx, args, 3)
                t.equal(res.code, 0, 'exits 0')
                const lines = stderrLines(res)
                t.equal(lines.filter(l => {
                    return l.startsWith('[adversary] auditor: ')
                }).length, 0, 'no activity lines')
                t.equal(lineFor(t, lines, 'iteration 1/'),
                    '[adversary] iteration 1/1',
                    'milestones print, against the effective budget')
                const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
                t.ok(fs.existsSync(path.join(dir, 'debug')),
                    'debug directory written')
            })
        })
}

/**
 * A one-iteration claude session where the auditor's stream carries
 * native tool calls, thinking, and model text before its result event.
 */
async function claudeActivitySession (ctx:Ctx):Promise<RunResult> {
    ctx.repo.writeConfig(ONE_ITERATION_CONFIG)
    makeChanges(ctx.repo)
    // the harness runs in the git root, which git reports resolved
    const root = fs.realpathSync(ctx.repo.dir)
    ctx.fake.setScenario({
        responses: cannedScenario().map(r => ({
            ...r,
            events: r.match === PERSONA_MATCH.auditor ?
                [
                    { reasoning: 'CLAUDE_THINKING_TEXT' },
                    {
                        tool: 'Read',
                        input: {
                            file_path: path.join(root, 'src/server/upload.ts')
                        }
                    },
                    { text: 'CLAUDE_MODEL_TEXT' },
                    {
                        tool: 'Grep',
                        input: {
                            pattern: 'sessionId',
                            path: path.join(root, 'src')
                        }
                    },
                ] :
                []
        }))
    })
    return run(ctx)
}

test('a claude session prints one activity line per tool call',
    async t => {
        await withRepo(async ctx => {
            const res = await claudeActivitySession(ctx)
            t.equal(res.code, 0, 'exits 0')
            const lines = stderrLines(res)
            const activity = lines
                .filter(l => /^\[adversary\] [a-z-]+: /.test(l))
                .filter(l => !l.startsWith('[adversary] verifier: '))
            t.deepEqual(activity, [
                '[adversary] auditor: read src/server/upload.ts',
                '[adversary] auditor: grep "sessionId" src',
            ], 'the auditor\'s two tool calls, labelled with its role')
            for (const text of ['CLAUDE_THINKING_TEXT', 'CLAUDE_MODEL_TEXT']) {
                t.ok(!res.stderr.includes(text), `${text} not printed`)
            }
            const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
            const a = frontmatter(path.join(dir, 'reviewer_01',
                'auditor.md'))
            t.equal(a.persona, 'auditor',
                'persona report from the result event')
        })
    })

test('a claude stream with no result event is retried, then fails',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [{
                match: PERSONA_MATCH.pragmatist,
                // a valid report, but only as assistant text
                stdout: turnReport({
                    findings: [
                        { id: 'PRA-01', severity: 'warning', title: 'bug' }
                    ]
                }),
                noResult: true
            }], { rulings: { 'AUD-01': CONFIRMED, 'RED-01': CONFIRMED } })
            t.equal(res.code, 0, 'exits 0')
            t.equal(callsOf(ctx, 'pragmatist').length, 2,
                'the pragmatist is invoked twice')
            const reviewerDir = path.join(sessionDir(ctx), 'reviewer_01')
            t.ok(!fs.existsSync(path.join(reviewerDir, 'pragmatist.md')),
                'no pragmatist report')
            const lines = stderrLines(res)
            t.ok(lines.some(l => l.startsWith(
                '[adversary] pragmatist-retry started (claude, ')),
            'a retry starts')
            t.ok(lines.some(l => l.startsWith('[adversary] pragmatist failed')),
                'the pragmatist row fails')
            t.ok(!lines.some(l => l.startsWith(
                '[adversary] pragmatist finished')), 'and never finishes')
            t.equal(summaryOf(ctx).degraded, true, 'degraded: true')
        })
    })

/**
 * A one-iteration pi session where the auditor's stream carries tool
 * executions, thinking, and model text before its final assistant
 * message.
 */
async function piActivitySession (ctx:Ctx):Promise<RunResult> {
    ctx.repo.writeConfig(effortConfig('pi'))
    makeChanges(ctx.repo)
    const root = fs.realpathSync(ctx.repo.dir)
    ctx.fake.setScenario({
        responses: cannedScenario().map(r => ({
            ...r,
            events: r.match === PERSONA_MATCH.auditor ?
                [
                    { reasoning: 'PI_THINKING_TEXT' },
                    { tool: 'read', input: { path: 'src/server/upload.ts' } },
                    { text: 'PI_MODEL_TEXT' },
                    {
                        tool: 'grep',
                        input: {
                            pattern: 'sessionId',
                            path: path.join(root, 'src')
                        }
                    },
                ] :
                []
        }))
    })
    return run(ctx)
}

test('a pi session prints one activity line per tool call', async t => {
    await withRepo(async ctx => {
        const res = await piActivitySession(ctx)
        t.equal(res.code, 0, 'exits 0')
        const lines = stderrLines(res)
        const activity = lines
            .filter(l => /^\[adversary\] [a-z-]+: /.test(l))
            .filter(l => !l.startsWith('[adversary] verifier: '))
        t.deepEqual(activity, [
            '[adversary] auditor: read src/server/upload.ts',
            '[adversary] auditor: grep "sessionId" src',
        ], 'the auditor\'s two tool calls, labelled with its role')
        for (const text of ['PI_THINKING_TEXT', 'PI_MODEL_TEXT']) {
            t.ok(!res.stderr.includes(text), `${text} not printed`)
        }
        const dir = path.join(ctx.repo.dir, '.scratch', 'review_01')
        const a = frontmatter(path.join(dir, 'reviewer_01', 'auditor.md'))
        t.equal(a.persona, 'auditor',
            'persona report from the last assistant message')
    })
})

test('a pi stream with no assistant message is retried, then fails',
    async t => {
        await withRepo(async ctx => {
            const res = await retrySession(ctx, [{
                match: PERSONA_MATCH.pragmatist,
                stdout: turnReport({
                    findings: [
                        { id: 'PRA-01', severity: 'warning', title: 'bug' }
                    ]
                }),
                noResult: true
            }], {
                config: effortConfig('pi'),
                rulings: { 'AUD-01': CONFIRMED, 'RED-01': CONFIRMED }
            })
            t.equal(res.code, 0, 'exits 0')
            t.equal(callsOf(ctx, 'pragmatist').length, 2,
                'the pragmatist is invoked twice')
            const reviewerDir = path.join(sessionDir(ctx), 'reviewer_01')
            t.ok(!fs.existsSync(path.join(reviewerDir, 'pragmatist.md')),
                'no pragmatist report')
            const lines = stderrLines(res)
            t.ok(lines.some(l => l.startsWith(
                '[adversary] pragmatist-retry started (pi, ')),
            'a retry starts')
            t.ok(lines.some(l => l.startsWith('[adversary] pragmatist failed')),
                'the pragmatist row fails')
            t.ok(!lines.some(l => l.startsWith(
                '[adversary] pragmatist finished')), 'and never finishes')
            t.equal(summaryOf(ctx).degraded, true, 'degraded: true')
        })
    })
