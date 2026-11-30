/** A seeded PRNG returning floats in [0, 1), for property tests. */
export function mulberry32 (seed:number):() => number {
    return function () {
        seed = (seed + 0x6D2B79F5) | 0
        let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
        return ((x ^ (x >>> 14)) >>> 0) / 4294967296
    }
}
