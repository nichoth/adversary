/**
 * Terminal helpers for the live status view: ANSI escapes, colours,
 * line fitting, and dots. Modelled on redeye's display module, copied
 * rather than taken as a dependency. Elapsed times use `formatElapsed`
 * in `progress.ts`.
 */
import type { DotStatus } from './display-state.js'

const ESC = '\x1b['

export const HIDE_CURSOR = `${ESC}?25l`
export const SHOW_CURSOR = `${ESC}?25h`

/**
 * Move the cursor up `n` lines to column 0 and erase from there to the
 * end of the screen; nothing when `n` is 0.
 */
export function eraseLines (n:number):string {
    return n > 0 ? `${ESC}${n}A\r${ESC}J` : ''
}

export type Colour = 'yellow'|'green'|'red'

const COLOURS:Record<Colour, number> = { red: 31, green: 32, yellow: 33 }

export function paint (text:string, colour:Colour):string {
    return `${ESC}${COLOURS[colour]}m${text}${ESC}39m`
}

export const FILLED_DOT = '●'
export const EMPTY_DOT = '○'

const DOT_COLOUR:Record<Exclude<DotStatus, 'empty'>, Colour> = {
    running: 'yellow',
    done: 'green',
    failed: 'red',
}

/**
 * A status dot: the empty glyph when not started, otherwise the filled
 * glyph, coloured yellow, green, or red when `color` is on.
 */
export function renderDot (status:DotStatus, color:boolean):string {
    if (status === 'empty') return EMPTY_DOT
    return color ? paint(FILLED_DOT, DOT_COLOUR[status]) : FILLED_DOT
}

/**
 * `text` clipped to at most `columns` characters (code points), ending
 * in an ellipsis when clipped. `text` must hold no escape codes.
 */
export function fitLine (text:string, columns:number):string {
    const chars = [...text]
    if (chars.length <= columns) return text
    if (columns <= 0) return ''
    return chars.slice(0, columns - 1).join('') + '…'
}
