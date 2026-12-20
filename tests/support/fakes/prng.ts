/**
 * Seeded PRNG for the test doubles. Deliberately a private copy: fakes must not import from `src/`
 * (they only depend on port types), and they must never touch `Math.random()`.
 */

/** mulberry32: 32-bit state, returns floats in [0, 1). Same seed ⇒ same sequence on every platform. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Small ergonomic wrapper over {@link mulberry32}.
 *
 * @example
 * const rng = new Rng(42);
 * rng.int(1, 6);          // 1..6 inclusive
 * rng.chance(0.25);       // true ~25 % of the time
 * rng.pick(['a', 'b']);   // one element
 */
export class Rng {
  private readonly nextFloat: () => number;

  constructor(seed: number) {
    this.nextFloat = mulberry32(seed);
  }

  /** Float in [0, 1). */
  next(): number {
    return this.nextFloat();
  }

  /** Integer in [min, max] (both inclusive). */
  int(min: number, max: number): number {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi < lo) return lo;
    return lo + Math.floor(this.nextFloat() * (hi - lo + 1));
  }

  /** `true` with probability `p` (clamped to [0, 1]). Always consumes exactly one draw. */
  chance(p: number): boolean {
    const draw = this.nextFloat();
    return draw < p;
  }

  /** Uniform element; throws on an empty list (programmer error in a test). */
  pick<T>(items: readonly T[]): T {
    const item = items[this.int(0, items.length - 1)];
    if (item === undefined) throw new Error('Rng.pick: empty list');
    return item;
  }

  /** Weighted pick: `entries` are `[value, weight]` pairs with non-negative weights. */
  weighted<T>(entries: readonly (readonly [T, number])[]): T {
    let total = 0;
    for (const [, w] of entries) total += w;
    let draw = this.nextFloat() * total;
    for (const [value, w] of entries) {
      draw -= w;
      if (draw < 0) return value;
    }
    const last = entries[entries.length - 1];
    if (last === undefined) throw new Error('Rng.weighted: empty list');
    return last[0];
  }

  /** Normal(mean, sd) via Box–Muller (consumes two draws). */
  normal(mean = 0, sd = 1): number {
    const u = Math.max(this.nextFloat(), Number.EPSILON);
    const v = this.nextFloat();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Fisher–Yates shuffle returning a new array. */
  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i -= 1) {
      const j = this.int(0, i);
      const a = out[i];
      const b = out[j];
      if (a !== undefined && b !== undefined) {
        out[i] = b;
        out[j] = a;
      }
    }
    return out;
  }
}
