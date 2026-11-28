import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { test } from '@substrate-system/tapzero'
import {
    installFakeHarness,
    type FakeHarness
} from './helpers/fake-harness.js'

interface FakeRun {
    code:number|null;
    stdout:string;
}

/**
 * Run a fake harness by name through PATH, as the CLI will.
 */
function runFake (
    fake:FakeHarness,
    name:string,
    args:string[],
    stdin:string
):Promise<FakeRun> {
    const child = spawn(name, args, {
        env: { ...process.env, ...fake.env, PATH: fake.path },
        stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', d => { stdout += d })
    child.stdin.end(stdin)
    return new Promise((resolve, reject) => {
        child.on('error', reject)
        child.on('close', code => resolve({ code, stdout }))
    })
}

test('fake harness answers from the scenario and logs each call',
    async t => {
        const fake = installFakeHarness()
        try {
            fake.setScenario({
                responses: [
                    { harness: 'codex', stdout: 'from codex' },
                    { match: 'PERSONA-A', times: 1, stdout: 'first' },
                    { match: 'PERSONA-A', stdout: 'retry' },
                    { harness: 'pi', exitCode: 3, stderr: 'boom' }
                ]
            })

            const a1 = await runFake(fake, 'claude', ['-p'], 'PERSONA-A')
            const a2 = await runFake(fake, 'claude', ['-p'], 'PERSONA-A')
            const c = await runFake(fake, 'codex', ['exec'], 'anything')
            const p = await runFake(fake, 'pi', [], 'other')
            const none = await runFake(fake, 'claude', [], 'unmatched')

            t.equal(a1.stdout, 'first', 'first matching response')
            t.equal(a2.stdout, 'retry', '`times` exhausts a response')
            t.equal(c.stdout, 'from codex', 'matches by harness name')
            t.equal(p.code, 3, 'non-zero exit code')
            t.equal(none.stdout, '', 'no match prints nothing')
            t.equal(none.code, 0, 'no match exits 0')

            const calls = fake.calls()
            t.deepEqual(
                calls.map(c => c.harness),
                ['claude', 'claude', 'codex', 'pi', 'claude'],
                'logs the harness name of every call'
            )
            t.deepEqual(calls[2].argv, ['exec'], 'logs argv')
            t.equal(calls[0].stdin, 'PERSONA-A', 'logs stdin')
        } finally {
            fake.cleanup()
        }
    })

test('fake codex writes its answer to --output-last-message', async t => {
    const fake = installFakeHarness()
    try {
        fake.setScenario({ responses: [{ stdout: 'final message' }] })
        const out = path.join(fake.binDir, '..', 'last.txt')
        await runFake(fake, 'codex', ['exec', '--output-last-message', out],
            'prompt')
        t.equal(fs.readFileSync(out, 'utf8'), 'final message',
            'writes the final message file')
    } finally {
        fake.cleanup()
    }
})

test('fake harness hangs until killed', async t => {
    const fake = installFakeHarness()
    try {
        fake.setScenario({ responses: [{ hang: true }] })
        const child = spawn('claude', [], {
            env: { ...process.env, ...fake.env, PATH: fake.path },
            stdio: ['pipe', 'ignore', 'ignore']
        })
        child.stdin.end('prompt')
        const exited = new Promise<boolean>(resolve => {
            child.on('close', () => resolve(true))
            setTimeout(() => resolve(false), 500)
        })
        t.equal(await exited, false, 'still running after 500ms')
        const closed = new Promise(resolve => child.on('close', resolve))
        child.kill('SIGKILL')
        await closed
        t.ok(true, 'killed')
    } finally {
        fake.cleanup()
    }
})
