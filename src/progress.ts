import type { Harness } from './config.js'
import type { InputKind, Mode, PersonaName } from './types.js'

/** A row in the progress view: a persona, the verifier, or the reporter. */
export type RoleLabel = PersonaName|'verifier'|'reporter'

/** What an agent is doing right now: a tool call, or reasoning. */
export type Activity =
    | { kind:'tool', tool:string, arg?:string }
    | { kind:'thinking' }

/**
 * Where a session is. `runSession` emits these; a display turns them
 * into output.
 */
export type ProgressEvent =
    | {
        kind:'session-start';
        budget:number;
        files:number;
        mode:Mode;
        input:InputKind;
    }
    | { kind:'iteration-start', iteration:number, budget:number }
    | {
        kind:'role-start';
        role:RoleLabel;
        harness:Harness;
        model:string;
        effort?:string;
        /** `true` for the second attempt, after a rejected reply. */
        retry:boolean;
    }
    | { kind:'role-retry', role:RoleLabel, error:string }
    | { kind:'role-activity', role:RoleLabel, activity:Activity }
    | {
        kind:'role-finish';
        role:RoleLabel;
        elapsedMs:number;
        /** The parsed result, e.g. `3 findings`. */
        result:string;
    }
    | { kind:'role-failure', role:RoleLabel, elapsedMs:number, error:string }
    | ({ kind:'verifier-tally' } & Tally)
    | {
        kind:'loop-end';
        outcome:'converged'|'budget-exhausted';
        iteration:number;
        budget:number;
        unresolved:number;
    }
    | {
        kind:'loop-end';
        outcome:'aborted';
        iteration:number;
        budget:number;
        /** Why: `verifier failed` or `every persona failed`. */
        reason:string;
    }
    | { kind:'interrupt' }
    /** Anything else worth a line: a warning or a notice. */
    | { kind:'note', text:string }

/** Ruling counts from one verifier report. */
export interface Tally {
    confirmed:number;
    refuted:number;
    unproven:number;
}

/** `4 confirmed, 1 refuted, 2 unproven`. */
export function formatTally (n:Tally):string {
    return `${n.confirmed} confirmed, ${n.refuted} refuted, ` +
        `${n.unproven} unproven`
}

function pad2 (n:number):string {
    return String(n).padStart(2, '0')
}

/** Elapsed time as `45s`, `3m 05s`, or `1h 02m`. */
export function formatElapsed (ms:number):string {
    const secs = Math.max(0, Math.floor(ms / 1000))
    if (secs < 60) return `${secs}s`
    const mins = Math.floor(secs / 60)
    if (mins < 60) return `${mins}m ${pad2(secs % 60)}s`
    return `${Math.floor(mins / 60)}h ${pad2(mins % 60)}m`
}
