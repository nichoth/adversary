import fs from 'node:fs'
import path from 'node:path'
import { makeTempDir, removeTempDir } from './tmp.js'

/**
 * Scenario file format, named by the ADVERSARY_FAKE_SCENARIO env var.
 *
 * The fake picks the first response whose `harness` (if set) equals the
 * name it was invoked as, and whose `match` (if set) is a substring of
 * the prompt on stdin (for a list, every item must be). A response with
 * `times` is used that many times, then skipped. With no matching
 * response it prints nothing and exits 0.
 */
export interface FakeResponse {
    harness?:'claude'|'codex'|'pi';
    match?:string|string[];
    times?:number;
    stdout?:string;
    /**
     * Written to the `--output-last-message` file instead of `stdout`,
     * when set. Lets a test tell the two apart.
     */
    lastMessage?:string;
    stderr?:string;
    exitCode?:number;
    /**
     * Never exit, until killed. The fake also starts a descendant that
     * never exits, so a test can tell the whole group was killed.
     */
    hang?:boolean;
}

export interface Scenario {
    responses:FakeResponse[];
}

/**
 * One line of the invocation log (JSON lines, ADVERSARY_FAKE_LOG).
 */
export interface FakeCall {
    harness:string;
    argv:string[];
    stdin:string;
    cwd:string;
}

export const HARNESS_NAMES = ['claude', 'codex', 'pi'] as const

export const SCENARIO_ENV = 'ADVERSARY_FAKE_SCENARIO'
export const LOG_ENV = 'ADVERSARY_FAKE_LOG'

const FAKE_SOURCE = `#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const harness = path.basename(process.argv[1])
const argv = process.argv.slice(2)

const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
const stdin = Buffer.concat(chunks).toString('utf8')

const logPath = process.env.${LOG_ENV}
if (logPath) {
    const entry = { harness, argv, stdin, cwd: process.cwd() }
    fs.appendFileSync(logPath, JSON.stringify(entry) + '\\n')
}

const scenarioPath = process.env.${SCENARIO_ENV}
let response = null
if (scenarioPath && fs.existsSync(scenarioPath)) {
    const scenario = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'))
    const statePath = scenarioPath + '.state.json'
    const used = fs.existsSync(statePath) ?
        JSON.parse(fs.readFileSync(statePath, 'utf8')) :
        {}
    const responses = scenario.responses || []
    for (let i = 0; i < responses.length; i++) {
        const r = responses[i]
        if (r.harness && r.harness !== harness) continue
        const match = r.match === undefined ? [] : [].concat(r.match)
        if (!match.every(m => stdin.includes(m))) continue
        if (r.times !== undefined && (used[i] || 0) >= r.times) continue
        if (r.times !== undefined) {
            // concurrent fakes read this file: write it atomically
            used[i] = (used[i] || 0) + 1
            const tmp = statePath + '.' + process.pid
            fs.writeFileSync(tmp, JSON.stringify(used))
            fs.renameSync(tmp, statePath)
        }
        response = r
        break
    }
}

if (response && response.hang) {
    const child = spawn(process.execPath,
        ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' })
    if (logPath) {
        fs.appendFileSync(logPath + '.pids',
            process.pid + '\\n' + child.pid + '\\n')
    }
    setInterval(() => {}, 1 << 30)
} else {
    const out = (response && response.stdout) || ''
    const lastIdx = argv.indexOf('--output-last-message')
    if (lastIdx !== -1 && argv[lastIdx + 1]) {
        const last = response && response.lastMessage !== undefined ?
            response.lastMessage :
            out
        fs.writeFileSync(argv[lastIdx + 1], last)
    }
    if (response && response.stderr) process.stderr.write(response.stderr)
    process.stdout.write(out, () => {
        process.exit((response && response.exitCode) || 0)
    })
}
`

export interface FakeHarness {
    /** Directory holding `claude`, `codex`, and `pi`. */
    binDir:string;
    /** Directory holding only `node` and `git` symlinks. */
    toolsDir:string;
    /** PATH with the fake harnesses first, then `node` and `git`. */
    path:string;
    /** PATH with `node` and `git` only, no harness binaries. */
    pathWithoutHarnesses:string;
    scenarioPath:string;
    logPath:string;
    env:Record<string, string>;
    setScenario(scenario:Scenario):void;
    /** Remove one fake binary, so it is no longer on PATH. */
    remove(name:typeof HARNESS_NAMES[number]):void;
    calls():FakeCall[];
    /** Pids of every hung fake and its descendant. */
    hungPids():number[];
    cleanup():void;
}

/**
 * Install the fake harness script as `claude`, `codex`, and `pi` in a
 * temp directory. `toolsDir` exposes `node` and `git` so tests can run
 * with a PATH that contains no real harness binary.
 */
export function installFakeHarness ():FakeHarness {
    const root = makeTempDir('adversary-fake-')
    const binDir = path.join(root, 'bin')
    const toolsDir = path.join(root, 'tools')
    fs.mkdirSync(binDir)
    fs.mkdirSync(toolsDir)

    for (const name of HARNESS_NAMES) {
        const file = path.join(binDir, name)
        fs.writeFileSync(file, FAKE_SOURCE)
        fs.chmodSync(file, 0o755)
    }

    fs.symlinkSync(process.execPath, path.join(toolsDir, 'node'))
    fs.symlinkSync(findOnPath('git'), path.join(toolsDir, 'git'))

    const scenarioPath = path.join(root, 'scenario.json')
    const logPath = path.join(root, 'calls.jsonl')

    function hungPids ():number[] {
        const file = logPath + '.pids'
        if (!fs.existsSync(file)) return []
        return fs.readFileSync(file, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map(Number)
    }

    return {
        binDir,
        toolsDir,
        path: [binDir, toolsDir].join(path.delimiter),
        pathWithoutHarnesses: toolsDir,
        scenarioPath,
        logPath,
        env: {
            [SCENARIO_ENV]: scenarioPath,
            [LOG_ENV]: logPath
        },
        setScenario (scenario) {
            fs.writeFileSync(scenarioPath, JSON.stringify(scenario))
            fs.rmSync(scenarioPath + '.state.json', { force: true })
        },
        remove (name) {
            fs.rmSync(path.join(binDir, name), { force: true })
        },
        calls () {
            if (!fs.existsSync(logPath)) return []
            return fs.readFileSync(logPath, 'utf8')
                .split('\n')
                .filter(Boolean)
                .map(line => JSON.parse(line) as FakeCall)
        },
        hungPids,
        cleanup () {
            // a test that failed may leave a hung fake behind
            for (const pid of hungPids()) {
                try {
                    process.kill(pid, 'SIGKILL')
                } catch {
                    // already gone
                }
            }
            removeTempDir(root)
        }
    }
}

function findOnPath (name:string):string {
    const dirs = (process.env.PATH || '').split(path.delimiter)
    for (const dir of dirs) {
        const full = path.join(dir, name)
        try {
            fs.accessSync(full, fs.constants.X_OK)
            return fs.realpathSync(full)
        } catch {
            // keep looking
        }
    }
    throw new Error(`${name} not found on PATH`)
}
