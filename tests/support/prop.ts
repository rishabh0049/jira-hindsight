import * as fc from 'fast-check';

/**
 * Runs a fast-check property. fast-check v5 unified sync/async properties: `assert` always returns a Promise,
 * so callers must `await checkProperty(...)` inside an `async` test (no floating promises).
 */
export async function checkProperty<Ts>(
  property: fc.Property<Ts>,
  params?: fc.Parameters<Ts>,
): Promise<void> {
  await fc.assert(property, params);
}
