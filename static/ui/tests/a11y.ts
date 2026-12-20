import { configureAxe } from 'vitest-axe';
import { expect } from 'vitest';

// jsdom has no layout/paint, so colour contrast cannot be computed here: it is asserted separately, from the
// token values, in src/styles/tokens.test.ts.
const axe = configureAxe({ rules: { 'color-contrast': { enabled: false } } });

export type ColorMode = 'light' | 'dark';

/** Runs axe on `container` with the page in the given colour mode and asserts zero violations. */
export async function expectNoA11yViolations(container: Element, mode: ColorMode): Promise<void> {
  document.documentElement.setAttribute('data-color-mode', mode);
  const results = await axe(container);
  expect(results).toHaveNoViolations();
}

/** Axe in BOTH colour modes (the brief's quality bar: 0 violations in light AND dark). */
export async function expectNoA11yViolationsInBothModes(container: Element): Promise<void> {
  await expectNoA11yViolations(container, 'light');
  await expectNoA11yViolations(container, 'dark');
}
