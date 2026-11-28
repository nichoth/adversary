import fs from 'node:fs'
import path from 'node:path'
import { test } from '@substrate-system/tapzero'
import { makeTempRepo, validConfig, type TempRepo } from './helpers/repo.js'
import {
    installFakeHarness,
    type FakeHarness
} from './helpers/fake-harness.js'
import { runCli, type RunResult } from './helpers/run-cli.js'

interface Ctx {
    repo:TempRepo;
    fake:FakeHarness;
}

async function withRepo (
    opts:{ git?:boolean },
    fn:(ctx:Ctx) => Promise<void>
):Promise<void> {
    const repo = makeTempRepo(opts)
    const fake = installFakeHarness()
    try {
        await fn({ repo, fake })
    } finally {
        repo.cleanup()
        fake.cleanup()
    }
}

/**
 * Every agent answers with an empty, valid report, so a run that passes
 * preflight completes its session.
 */
const EMPTY_REPORT = [
    '---',
    'verdict: approve',
    'findings: []',
    'defended: []',
    'withdrawn: []',
    'rulings: {}',
    '---',
    ''
].join('\n')

function run (ctx:Ctx, args:string[] = []):Promise<RunResult> {
    ctx.fake.setScenario({ responses: [{ stdout: EMPTY_REPORT }] })
    return runCli(args, {
        cwd: ctx.repo.dir,
        path: ctx.fake.path,
        env: ctx.fake.env
    })
}

test('outside a git repository: exit 1, no outDir', async t => {
    await withRepo({ git: false }, async ctx => {
        ctx.repo.writeConfig(validConfig())
        const res = await run(ctx)
        t.equal(res.code, 1, 'exits 1')
        t.equal(res.stdout, '', 'stdout is empty')
        t.ok(res.stderr.length > 0, 'stderr has an error')
        t.ok(!ctx.repo.exists('.scratch'), 'no outDir')
    })
})

test('no .adversary.jsonc: exit 1, no outDir', async t => {
    await withRepo({}, async ctx => {
        const res = await run(ctx)
        t.equal(res.code, 1, 'exits 1')
        t.equal(res.stdout, '', 'stdout is empty')
        t.ok(!ctx.repo.exists('.scratch'), 'no outDir')
    })
})

test('a config with comments and trailing commas passes', async t => {
    await withRepo({}, async ctx => {
        ctx.repo.writeConfig([
            '// adversary config',
            '{',
            '    /* reviewers */',
            '    "reviewer": { "harness": "claude", "model": "a", },',
            '    "verifier": { "harness": "codex", "model": "b" }, // last',
            '}'
        ].join('\n'))
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
    })
})

test('a config that is not valid JSONC exits 1', async t => {
    await withRepo({}, async ctx => {
        ctx.repo.writeConfig('{ "reviewer": ')
        const res = await run(ctx)
        t.equal(res.code, 1, 'exits 1')
        t.equal(res.stdout, '', 'stdout is empty')
    })
})

test('an unknown harness name exits 1', async t => {
    const cases = [
        validConfig({ reviewer: { harness: 'gemini', model: 'x' } }),
        validConfig({ verifier: { harness: 'gemini', model: 'x' } }),
        validConfig({ reporter: { harness: 'gemini', model: 'x' } }),
        // the key is `harness`, not `agent`
        validConfig({ reviewer: { agent: 'claude', model: 'x' } })
    ]
    for (const config of cases) {
        await withRepo({}, async ctx => {
            ctx.repo.writeConfig(config)
            const res = await run(ctx)
            t.equal(res.code, 1, 'exits 1: ' + JSON.stringify(config))
            t.equal(res.stdout, '', 'stdout is empty')
            t.ok(!ctx.repo.exists('.scratch'), 'no outDir')
        })
    }
})

test('a config missing reviewer or verifier exits 1', async t => {
    const noReviewer:Record<string, unknown> = validConfig()
    delete noReviewer.reviewer
    const noVerifier:Record<string, unknown> = validConfig()
    delete noVerifier.verifier
    const noModel = validConfig({ verifier: { harness: 'codex' } })

    for (const config of [noReviewer, noVerifier, noModel]) {
        await withRepo({}, async ctx => {
            ctx.repo.writeConfig(config)
            const res = await run(ctx)
            t.equal(res.code, 1, 'exits 1: ' + JSON.stringify(config))
            t.equal(res.stdout, '', 'stdout is empty')
            t.ok(!ctx.repo.exists('.scratch'), 'no outDir')
        })
    }
})

test('reporter is optional', async t => {
    await withRepo({}, async ctx => {
        ctx.repo.writeConfig(validConfig())
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0 without a reporter')
    })
})

test('a non-integer or < 1 budget exits 1', async t => {
    for (const budget of [0, -1, 1.5, '3', null]) {
        await withRepo({}, async ctx => {
            ctx.repo.writeConfig(validConfig({ budget }))
            const res = await run(ctx)
            t.equal(res.code, 1, 'exits 1: budget ' + JSON.stringify(budget))
            t.equal(res.stdout, '', 'stdout is empty')
            t.ok(!ctx.repo.exists('.scratch'), 'no outDir')
        })
    }
})

test('budget of 1 is valid', async t => {
    await withRepo({}, async ctx => {
        ctx.repo.writeConfig(validConfig({ budget: 1 }))
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0')
    })
})

test('invalid optional numeric keys and outDir exit 1', async t => {
    const cases = [
        { timeout: 0 },
        { timeout: 'long' },
        { maxChars: -5 },
        { maxFindings: 2.5 },
        { outDir: '' },
        { outDir: 7 }
    ]
    for (const override of cases) {
        await withRepo({}, async ctx => {
            ctx.repo.writeConfig(validConfig(override))
            const res = await run(ctx)
            t.equal(res.code, 1, 'exits 1: ' + JSON.stringify(override))
            t.equal(res.stdout, '', 'stdout is empty')
        })
    }
})

test('a configured harness missing from PATH exits 1', async t => {
    const cases = [
        { missing: 'claude', config: validConfig() },
        { missing: 'codex', config: validConfig() },
        {
            missing: 'pi',
            config: validConfig({ reporter: { harness: 'pi', model: 'r' } })
        }
    ] as const
    for (const { missing, config } of cases) {
        await withRepo({}, async ctx => {
            ctx.repo.writeConfig(config)
            ctx.fake.remove(missing)
            const res = await run(ctx)
            t.equal(res.code, 1, `exits 1 without ${missing}`)
            t.equal(res.stdout, '', 'stdout is empty')
            t.ok(!ctx.repo.exists('.scratch'), 'no outDir')
        })
    }
})

test('a harness binary that is not executable counts as missing',
    async t => {
        await withRepo({}, async ctx => {
            ctx.repo.writeConfig(validConfig())
            fs.chmodSync(path.join(ctx.fake.binDir, 'codex'), 0o644)
            const res = await run(ctx)
            t.equal(res.code, 1, 'exits 1')
            t.equal(res.stdout, '', 'stdout is empty')
        })
    })

test('a harness not named in the config may be absent', async t => {
    await withRepo({}, async ctx => {
        ctx.repo.writeConfig(validConfig())
        ctx.fake.remove('pi')
        const res = await run(ctx)
        t.equal(res.code, 0, 'exits 0 without pi')
    })
})

test('config is read from the repository root, not cwd', async t => {
    await withRepo({}, async ctx => {
        ctx.repo.writeConfig(validConfig())
        ctx.repo.write('sub/dir/file.txt', 'hello\n')
        ctx.fake.setScenario({ responses: [{ stdout: EMPTY_REPORT }] })
        const res = await runCli([], {
            cwd: ctx.repo.dir + '/sub/dir',
            path: ctx.fake.path,
            env: ctx.fake.env
        })
        t.equal(res.code, 0, 'exits 0 from a subdirectory')
    })
})
