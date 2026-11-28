import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const created = new Set<string>()
const everCreated:string[] = []

/**
 * Create a temp directory that `removeAll` (or process exit) deletes.
 */
export function makeTempDir (prefix = 'adversary-test-'):string {
    const dir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    )
    created.add(dir)
    everCreated.push(dir)
    return dir
}

export function removeTempDir (dir:string):void {
    fs.rmSync(dir, { recursive: true, force: true })
    created.delete(dir)
}

export function removeAllTempDirs ():void {
    for (const dir of [...created]) removeTempDir(dir)
}

/**
 * Every temp directory created in this process, removed or not.
 */
export function allTempDirs ():string[] {
    return [...everCreated]
}

/**
 * Every temp directory not yet removed.
 */
export function remainingTempDirs ():string[] {
    return [...created]
}

process.on('exit', removeAllTempDirs)
