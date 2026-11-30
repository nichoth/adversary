import fs from 'node:fs'
import path from 'node:path'
import { test } from '@substrate-system/tapzero'
import { codexEvents } from '../src/adapters/codex.js'
import {
    claudeEvents,
    claudeFinalMessage
} from '../src/adapters/claude.js'
import { piEvents, piFinalMessage } from '../src/adapters/pi.js'
import type { Activity } from '../src/progress.js'

/** Tests are bundled in memory and run from the repo root. */
function fixture (name:string):string {
    const file = path.join(process.cwd(), 'test', 'fixtures', name)
    return fs.readFileSync(file, 'utf8')
}

function tools (events:Activity[]):string[] {
    return events.flatMap(e => e.kind === 'tool' ?
        [e.arg === undefined ? e.tool : `${e.tool} ${e.arg}`] :
        [])
}

const SKILLS = '/home/user/.codex/plugins/cache/openai-curated-remote/' +
    'superpowers/7.0.1/skills/using-superpowers'

test('codex parser turns recorded tool calls into activity', t => {
    const lines = fixture('codex-exec.jsonl').split('\n')
    const events = lines.flatMap(line => codexEvents(line))
    t.deepEqual(tools(events), [
        `read ${SKILLS}/SKILL.md`,
        `read ${SKILLS}/references/codex-tools.md`,
        'read package.json',
        'grep "tap-spec"',
        'list src',
        `read ${SKILLS}/SKILL.md`,
        'grep "output-last-message" src/adapters',
        'read src/adapters/codex.ts',
        `read ${SKILLS}/references/codex-tools.md`,
    ], 'one event per started command, with tool and main argument')
})

test('codex parser maps common shell commands', t => {
    const started = (command:string) => JSON.stringify({
        type: 'item.started',
        item: { id: 'i', type: 'command_execution', command },
    })
    const cases:[string, string][] = [
        ['/bin/bash -lc "head -n 40 src/a.ts"', 'read src/a.ts'],
        ['rg -n -g \'*.ts\' sessionId src/', 'grep "sessionId" src/'],
        ['grep -rn -e "x y" lib', 'grep "x y" lib'],
        ['find src -name "*.ts"', 'list src'],
        ['ls', 'list .'],
        ['rg --files src', 'list src'],
        ['/bin/zsh -lc "cat a.ts | head -5"', 'read a.ts'],
        ['npm test', 'run npm test'],
    ]
    for (const [command, line] of cases) {
        t.deepEqual(tools(codexEvents(started(command))), [line], command)
    }
})

test('codex parser marks reasoning as thinking, never as text', t => {
    const reasoning = JSON.stringify({
        type: 'item.completed',
        item: { id: 'r', type: 'reasoning', text: 'secret plan' },
    })
    const message = JSON.stringify({
        type: 'item.completed',
        item: { id: 'm', type: 'agent_message', text: 'model text' },
    })
    t.deepEqual(codexEvents(reasoning), [{ kind: 'thinking' }],
        'reasoning is a thinking marker')
    t.deepEqual(codexEvents(message), [{ kind: 'thinking' }],
        'model text is a thinking marker')
})

test('codex parser skips non-JSON and unknown lines', t => {
    const lines = [
        '',
        'not json',
        '{"type":',
        '42',
        'null',
        '[]',
        '{"type":"mystery.event"}',
        '{"type":"item.started","item":{"type":"brand_new"}}',
        '{"type":"item.started","item":null}',
        '{"type":"item.started","item":{"type":"command_execution"}}',
        '{"type":"item.started","item":' +
            '{"type":"command_execution","command":42}}',
        '{"type":"thread.started","thread_id":"x"}',
    ]
    for (const line of lines) {
        let events:Activity[]|null = null
        try {
            events = codexEvents(line)
        } catch {
            // reported below
        }
        t.ok(events, `no throw: ${line}`)
        t.deepEqual(tools(events ?? []), [], `no tool call: ${line}`)
    }
})

const CLAUDE_CWD = '/home/user/project'

test('claude parser turns recorded tool calls into activity', t => {
    const lines = fixture('claude-stream.jsonl').split('\n')
    const events = lines.flatMap(line => claudeEvents(line, CLAUDE_CWD))
    t.deepEqual(tools(events), [
        'read package.json',
        'grep "tap-spec"',
        'glob src/adapters/**',
    ], 'one event per tool_use, paths relative to the cwd')
    t.ok(events.some(e => e.kind === 'thinking'),
        'model text is a thinking marker')
})

test('claude parser maps tool inputs and keeps outside paths', t => {
    const use = (name:string, input:unknown) => JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'x', name, input }] },
    })
    const cases:[string, unknown, string][] = [
        ['Read', { file_path: `${CLAUDE_CWD}/src/a.ts` }, 'read src/a.ts'],
        ['Read', { file_path: '/etc/hosts' }, 'read /etc/hosts'],
        ['Grep', { pattern: 'x y', path: '/home/user/project/lib' },
            'grep "x y" lib'],
        ['Grep', { pattern: 'id' }, 'grep "id"'],
        ['Glob', { pattern: '**/*.ts', path: '/home/user/project/src' },
            'glob src/**/*.ts'],
        ['WebFetch', { url: 'https://example.com' }, 'webfetch'],
        ['Read', null, 'read'],
    ]
    for (const [name, input, line] of cases) {
        t.deepEqual(tools(claudeEvents(use(name, input), CLAUDE_CWD)),
            [line], `${name} ${JSON.stringify(input)}`)
    }
})

test('claude parser marks thinking and text, never prints them', t => {
    const line = JSON.stringify({
        type: 'assistant',
        message: {
            content: [
                { type: 'thinking', thinking: 'secret plan' },
                { type: 'text', text: 'model text' },
            ],
        },
    })
    t.deepEqual(claudeEvents(line),
        [{ kind: 'thinking' }, { kind: 'thinking' }],
        'thinking markers only')
})

test('claude parser skips non-JSON and unknown lines', t => {
    const lines = [
        '',
        'not json',
        '{"type":',
        '42',
        'null',
        '[]',
        '{"type":"mystery"}',
        '{"type":"system","subtype":"init"}',
        '{"type":"rate_limit_event"}',
        '{"type":"user","message":{"content":[{"type":"tool_result"}]}}',
        '{"type":"assistant"}',
        '{"type":"assistant","message":null}',
        '{"type":"assistant","message":{"content":"text"}}',
        '{"type":"assistant","message":{"content":[null,42]}}',
        '{"type":"assistant","message":{"content":[{"type":"tool_use"}]}}',
        '{"type":"result","result":"done"}',
    ]
    for (const line of lines) {
        let events:Activity[]|null = null
        try {
            events = claudeEvents(line, CLAUDE_CWD)
        } catch {
            // reported below
        }
        t.ok(events, `no throw: ${line}`)
        t.deepEqual(tools(events ?? []), [], `no tool call: ${line}`)
    }
})

test('claude extractor takes the result event\'s text', t => {
    t.equal(claudeFinalMessage(fixture('claude-stream.jsonl')),
        '`tap-spec` is a devDependency (^5.0.0) used in the `test` ' +
        'script, and it shows up in 11 files, including ' +
        '`test/adapters.ts`, `AGENTS.md`, and `package-lock.json`. ' +
        '`src/adapters` contains `claude.ts`, `codex.ts`, `index.ts`, ' +
        'and `pi.ts`.', 'the recorded final message')
})

test('claude extractor finds no message without a usable result', t => {
    const result = (e:object) => JSON.stringify({ type: 'result', ...e })
    const streams = [
        '',
        'not json\n',
        '{"type":"assistant","message":{"content":[]}}\n',
        result({ subtype: 'success', is_error: true, result: 'boom' }),
        result({ subtype: 'error_max_turns', is_error: false }),
        result({ subtype: 'success', result: 42 }),
    ]
    for (const stdout of streams) {
        let text:string|null|undefined
        try {
            text = claudeFinalMessage(stdout)
        } catch {
            // reported below
        }
        t.equal(text, null, `no message: ${JSON.stringify(stdout)}`)
    }
    t.equal(claudeFinalMessage('junk\n' + result({ result: 'a' }) +
        '\n' + result({ result: 'b' }) + '\ntrailing junk'), 'b',
    'the last result event wins, junk lines are skipped')
})

const PI_CWD = '/home/user/project'

test('pi parser turns recorded tool calls into activity', t => {
    const lines = fixture('pi-json.jsonl').split('\n')
    const events = lines.flatMap(line => piEvents(line, PI_CWD))
    t.deepEqual(tools(events), [
        'read src/a.ts',
        'grep "sessionId" src',
        'list src',
        'find src/*.ts',
    ], 'one event per tool execution, with tool and main argument')
    t.ok(events.some(e => e.kind === 'thinking'),
        'reasoning is a thinking marker')
})

test('pi parser maps tool args and makes paths relative', t => {
    const start = (toolName:string, args:unknown) => JSON.stringify({
        type: 'tool_execution_start',
        toolCallId: 'x',
        toolName,
        args,
    })
    const cases:[string, unknown, string][] = [
        ['read', { path: `${PI_CWD}/src/a.ts` }, 'read src/a.ts'],
        ['read', { path: '/etc/hosts' }, 'read /etc/hosts'],
        ['grep', { pattern: 'x y', path: `${PI_CWD}/lib` },
            'grep "x y" lib'],
        ['grep', { pattern: 'id' }, 'grep "id"'],
        ['grep', { pattern: 'id', path: '.' }, 'grep "id"'],
        ['find', { pattern: '*.ts' }, 'find *.ts'],
        ['ls', {}, 'list .'],
        ['ls', { path: 'src' }, 'list src'],
        ['bash', { command: 'rm -rf /' }, 'bash'],
        ['read', null, 'read'],
    ]
    for (const [name, args, line] of cases) {
        t.deepEqual(tools(piEvents(start(name, args), PI_CWD)),
            [line], `${name} ${JSON.stringify(args)}`)
    }
})

test('pi parser marks thinking and text, never prints them', t => {
    const update = (type:string) => JSON.stringify({
        type: 'message_update',
        assistantMessageEvent: { type, contentIndex: 0, delta: 'secret' },
    })
    t.deepEqual(piEvents(update('thinking_start')), [{ kind: 'thinking' }],
        'reasoning starts a thinking marker')
    t.deepEqual(piEvents(update('text_start')), [{ kind: 'thinking' }],
        'model text starts a thinking marker')
    t.deepEqual(piEvents(update('thinking_delta')), [],
        'deltas add nothing')
})

test('pi parser skips non-JSON and unknown lines', t => {
    const lines = [
        '',
        'not json',
        '{"type":',
        '42',
        'null',
        '[]',
        '{"type":"mystery"}',
        '{"type":"session","cwd":"/x"}',
        '{"type":"message_update"}',
        '{"type":"message_update","assistantMessageEvent":null}',
        '{"type":"tool_execution_start"}',
        '{"type":"tool_execution_start","toolName":42}',
        '{"type":"tool_execution_end","toolName":"read"}',
        '{"type":"message_end","message":{"role":"assistant",' +
            '"content":[{"type":"toolCall","name":"read"}]}}',
    ]
    for (const line of lines) {
        let events:Activity[]|null = null
        try {
            events = piEvents(line, PI_CWD)
        } catch {
            // reported below
        }
        t.ok(events, `no throw: ${line}`)
        t.deepEqual(tools(events ?? []), [], `no tool call: ${line}`)
    }
})

test('pi extractor takes the last assistant message', t => {
    t.equal(piFinalMessage(fixture('pi-json.jsonl')),
        '---\npersona: auditor\n---\n\nDONE',
        'the recorded final message')
})

test('pi extractor finds no message without a usable reply', t => {
    const end = (message:object) => JSON.stringify({
        type: 'message_end',
        message: { role: 'assistant', ...message },
    })
    const text = (s:string) => ({ type: 'text', text: s })
    const streams = [
        '',
        'not json\n',
        fixture('pi-json-error.jsonl'),
        end({ content: [], stopReason: 'stop' }),
        end({ content: [{ type: 'toolCall', name: 'read' }] }),
        end({ content: [text('partial')], stopReason: 'aborted' }),
        end({ content: 'text' }),
        end({ content: [text('a')], stopReason: 'stop' }) + '\n' +
            end({ content: [text('b')], stopReason: 'error' }),
        JSON.stringify({
            type: 'message_end',
            message: { role: 'user', content: [text('prompt')] },
        }),
    ]
    for (const stdout of streams) {
        let message:string|null|undefined
        try {
            message = piFinalMessage(stdout)
        } catch {
            // reported below
        }
        t.equal(message, null,
            `no message: ${JSON.stringify(stdout).slice(0, 60)}`)
    }
    t.equal(piFinalMessage(
        end({ content: [text('a')], stopReason: 'stop' }) + '\njunk\n' +
        end({
            content: [{ type: 'thinking', thinking: 'x' }, text('b'),
                text('c')],
            stopReason: 'stop'
        }) + '\n' +
        JSON.stringify({ type: 'agent_end', messages: [] })),
    'bc', 'the last assistant message wins, its text blocks joined')
})
