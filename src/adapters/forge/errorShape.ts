/**
 * Defensive, SDK-agnostic helpers to inspect thrown values. Adapters never `instanceof` SDK error classes: class
 * identity is unreliable across bundles and fakes, and several SDK classes do not set `name`
 * (e.g. `@forge/events` errors all report `name === 'Error'`), so we read the constructor chain instead.
 */

/** Constructor names along the prototype chain, most specific first (`['PartialSuccessError','EventsError','Error']`). */
export function constructorChain(err: unknown): string[] {
  const names: string[] = [];
  if (typeof err !== 'object' || err === null) return names;
  let proto: unknown = Object.getPrototypeOf(err);
  for (let depth = 0; depth < 12 && typeof proto === 'object' && proto !== null; depth += 1) {
    const ctor: unknown = Object.getOwnPropertyDescriptor(proto, 'constructor')?.value;
    if (typeof ctor === 'function' && ctor.name !== '') names.push(ctor.name);
    proto = Object.getPrototypeOf(proto);
  }
  return names;
}

export function hasConstructorNamed(err: unknown, name: string): boolean {
  return constructorChain(err).includes(name);
}

function readOwn(obj: unknown, key: string): unknown {
  if (typeof obj !== 'object' || obj === null) return undefined;
  return Reflect.get(obj, key);
}

export function readString(obj: unknown, key: string): string | undefined {
  const v = readOwn(obj, key);
  return typeof v === 'string' ? v : undefined;
}

export function readNumber(obj: unknown, key: string): number | undefined {
  const v = readOwn(obj, key);
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function readObject(obj: unknown, key: string): object | undefined {
  const v = readOwn(obj, key);
  return typeof v === 'object' && v !== null ? v : undefined;
}

/** `AbortError` / `TimeoutError` (DOMException or Error), the shapes `AbortSignal.timeout`/`abort()` produce. */
export function isAbortLike(err: unknown): boolean {
  const name = readString(err, 'name');
  return name === 'AbortError' || name === 'TimeoutError';
}
