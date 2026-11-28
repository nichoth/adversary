import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { makeTempDir, removeTempDir } from './tmp.js'

export interface TempRepo {
    dir:string;
    write(file:string, content:string):void;
    writeConfig(config:unknown):void;
    git(...args:string[]):string;
    exists(file:string):boolean;
    cleanup():void;
}

export interface TempRepoOptions {
    /** Initialise a git repository (default true). */
    git?:boolean;
    /** Make an initial commit (default true when `git` is true). */
    commit?:boolean;
}

/**
 * A valid config, using the fake harness for every role.
 */
export function validConfig (overrides:Record<string, unknown> = {}) {
    return {
        budget: 3,
        reviewer: { harness: 'claude', model: 'fake-reviewer' },
        verifier: { harness: 'codex', model: 'fake-verifier' },
        ...overrides
    }
}

/**
 * Create a throwaway directory, by default a git repository with one
 * commit. Git runs with no user or system config.
 */
export function makeTempRepo (opts:TempRepoOptions = {}):TempRepo {
    const useGit = opts.git ?? true
    const dir = makeTempDir('adversary-repo-')

    const git = (...args:string[]):string => {
        return execFileSync('git', args, {
            cwd: dir,
            env: gitEnv(),
            encoding: 'utf8'
        })
    }

    const repo:TempRepo = {
        dir,
        write (file, content) {
            const full = path.join(dir, file)
            fs.mkdirSync(path.dirname(full), { recursive: true })
            fs.writeFileSync(full, content)
        },
        writeConfig (config) {
            const text = typeof config === 'string' ?
                config :
                JSON.stringify(config, null, 4)
            repo.write('.adversary.jsonc', text)
        },
        git,
        exists (file) {
            return fs.existsSync(path.join(dir, file))
        },
        cleanup () {
            removeTempDir(dir)
        }
    }

    if (useGit) {
        git('init', '-q', '-b', 'main')
        if (opts.commit ?? true) {
            repo.write('README.md', '# temp repo\n')
            git('add', '-A')
            git('commit', '-q', '-m', 'initial')
        }
    }

    return repo
}

/**
 * Environment for git that ignores user config and stops repository
 * discovery at the system temp directory, so a temp dir that is not a
 * repository never finds a parent one.
 */
export function gitEnv ():NodeJS.ProcessEnv {
    return {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CEILING_DIRECTORIES: fs.realpathSync(os.tmpdir()),
        GIT_AUTHOR_NAME: 'test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'test',
        GIT_COMMITTER_EMAIL: 'test@example.com'
    }
}
