import os from 'node:os'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { build } from 'esbuild'
import { SHARD_ENV, TAG } from './helpers/shard.js'

/**
 * Run the suite in parallel. Bundle `test/index.ts` once, run it in N
 * node processes that each take every N-th test (see `shard.ts`), and
 * merge their TAP output into one stream in the original test order,
 * renumbered, with one plan.
 *
 * TEST_JOBS sets N (default: the CPU count, at most 8).
 */

interface Block {
    lines:string[];
    done:boolean;
}

interface Shard {
    id:number;
    /** Keyed by the shard's tag: a test index, or `end`. */
    blocks:Map<string, Block>;
    current:Block|null;
    /** Saw the plan line; what follows is the shard's own summary. */
    planned:boolean;
    failed:boolean;
    ended:boolean;
    code:number|null;
}

const jobs = jobCount(process.env.TEST_JOBS)

const result = await build({
    entryPoints: ['test/index.ts'],
    bundle: true,
    platform: 'node',
    format: 'esm',
    keepNames: true,
    write: false,
    logLevel: 'warning'
})
const bundle = result.outputFiles[0].text

let total:number|null = null
let next = 0
let count = 0
let pass = 0
let fail = 0

const shards:Shard[] = Array.from({ length: jobs }, (_, id) => ({
    id,
    blocks: new Map(),
    current: null,
    planned: false,
    failed: false,
    ended: false,
    code: null
}))

out('TAP version 13')
await Promise.all(shards.map(runShard))
finish()

function runShard (shard:Shard):Promise<void> {
    const child = spawn(process.execPath, ['--input-type=module'], {
        env: { ...process.env, [SHARD_ENV]: `${shard.id}/${jobs}` },
        stdio: ['pipe', 'pipe', 'inherit']
    })
    child.stdin.end(bundle)

    const lines = readline.createInterface({ input: child.stdout })
    lines.on('line', line => onLine(shard, line))

    const closed = new Promise<void>(resolve => {
        lines.on('close', () => resolve())
    })
    const exited = new Promise<void>(resolve => {
        child.on('close', code => {
            shard.code = code
            resolve()
        })
    })
    return Promise.all([closed, exited]).then(() => {
        shard.ended = true
        endBlock(shard)
        flush()
    })
}

function onLine (shard:Shard, line:string):void {
    if (shard.planned) return
    if (line.startsWith(TAG)) {
        const label = line.slice(TAG.length)
        if (label.startsWith('total ')) {
            total ??= Number(label.slice('total '.length))
            flush()
            return
        }
        endBlock(shard)
        shard.current = { lines: [], done: false }
        shard.blocks.set(label, shard.current)
        flush()
        return
    }
    if (/^1\.\.\d+$/.test(line)) {
        // tapzero prints a blank line before its plan
        const lines = shard.current?.lines
        if (lines && lines[lines.length - 1] === '') lines.pop()
        shard.planned = true
        endBlock(shard)
        flush()
        return
    }
    if (line === 'TAP version 13') return
    if (line.startsWith('not ok ')) shard.failed = true
    if (shard.current) {
        shard.current.lines.push(line)
    } else if (line.trim()) {
        out(line)
    }
}

function endBlock (shard:Shard):void {
    if (shard.current) shard.current.done = true
    shard.current = null
}

/**
 * Print finished tests in order, as far as the next one not yet done.
 * A test whose shard ended without running it (a crash) is skipped;
 * `finish` reports the crash.
 */
function flush ():void {
    if (total === null) return
    while (next < total) {
        const shard = shards[next % jobs]
        const block = shard.blocks.get(String(next))
        if (block && !block.done) return
        if (!block && !shard.ended) return
        if (block) {
            emit(block.lines)
            shard.blocks.delete(String(next))
        }
        next++
    }
}

function finish ():void {
    flush()
    // anything left over, if a shard died before reporting its total
    for (const shard of shards) {
        const left = [...shard.blocks.keys()]
            .filter(key => key !== 'end')
            .sort((a, b) => Number(a) - Number(b))
        for (const key of left) emit(shard.blocks.get(key)!.lines)
    }

    // one cleanup check per shard, under a single heading
    let heading = false
    for (const shard of shards) {
        const block = shard.blocks.get('end')
        if (!block) continue
        emit(block.lines.filter(line => {
            if (!line.startsWith('# ')) return true
            if (heading) return false
            heading = true
            return true
        }))
    }

    const crashed = shards.filter(shard => {
        return !shard.planned || (shard.code !== 0 && !shard.failed)
    })
    if (crashed.length) {
        out('# test shards')
        emit(crashed.map(shard => {
            return `not ok 0 shard ${shard.id}/${jobs} exited with code ` +
                `${shard.code} before finishing`
        }))
    }

    out('')
    out(`1..${count}`)
    out(`# tests ${count}`)
    out(`# pass  ${pass}`)
    if (fail) {
        out(`# fail  ${fail}`)
    } else {
        out('')
        out('# ok')
    }
    process.exitCode = fail ? 1 : 0
}

/** Print lines, renumbering assertions in output order. */
function emit (lines:string[]):void {
    for (const line of lines) {
        const m = /^(not ok|ok) \d+/.exec(line)
        if (!m) {
            out(line)
            continue
        }
        count++
        if (m[1] === 'ok') {
            pass++
        } else {
            fail++
        }
        out(`${m[1]} ${count}${line.slice(m[0].length)}`)
    }
}

function out (line:string):void {
    process.stdout.write(line + '\n')
}

function jobCount (value:string|undefined):number {
    if (value === undefined || value === '') {
        return Math.min(os.availableParallelism(), 8)
    }
    const n = Number(value)
    if (!Number.isInteger(n) || n < 1) {
        throw new Error(`TEST_JOBS must be a positive integer: ${value}`)
    }
    return n
}
