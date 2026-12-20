import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (name: string): string =>
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- fixed names under src/styles
  readFileSync(resolve(process.cwd(), 'src/styles', name), 'utf8');
const css = read('tokens.css');

function block(selectorStart: string, from = 0): string {
  const i = css.indexOf(selectorStart, from);
  if (i < 0) throw new Error(`missing ${selectorStart}`);
  let depth = 0;
  let start = -1;
  for (let j = css.indexOf('{', i); j < css.length; j++) {
    if (css[j] === '{') {
      depth++;
      if (start < 0) start = j + 1;
    } else if (css[j] === '}' && --depth === 0) return css.slice(start, j);
  }
  throw new Error('unbalanced');
}

function vars(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--hs-(?:fb|loss)-[\w-]+):\s*([^;]+);/g))
    out[m[1] ?? ''] = (m[2] ?? '').trim();
  return out;
}

const lightOnly = block(':root {');
const light = vars(lightOnly);
const dark = { ...light, ...vars(block("[data-color-mode='dark'] {")) };
const autoBody = block(':root:not([data-color-mode');
const darkBody = block("[data-color-mode='dark'] {");

const lin = (c: number): number => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
function lum(hex: string): number {
  expect(hex).toMatch(/^#[0-9a-f]{6}$/i);
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// Atlassian's own default-theme surfaces (what --ds-surface* resolve to inside Jira) plus our fallbacks.
const SURFACES = {
  light: [
    '#ffffff',
    '#f8f8f8',
    '#f1f2f4',
    light['--hs-fb-surface'] ?? '',
    light['--hs-fb-surface-sunken'] ?? '',
  ],
  dark: [
    '#1f1f21',
    '#18191a',
    '#242528',
    '#2b2c2f',
    dark['--hs-fb-surface'] ?? '',
    dark['--hs-fb-surface-overlay'] ?? '',
  ],
} as const;

describe.each([
  ['light', light, SURFACES.light],
  ['dark', dark, SURFACES.dark],
] as const)('%s palette', (mode, p, surfaces) => {
  const steps = [1, 2, 3, 4, 5] as const;

  it.each(steps)('loss step %i: mark >= 3:1 and text >= 4.5:1 on every surface', (n) => {
    for (const s of surfaces) {
      expect(
        contrast(p[`--hs-loss-${n}`] ?? '', s),
        `${mode} mark ${n} on ${s}`,
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrast(p[`--hs-loss-${n}-text`] ?? '', s),
        `${mode} text ${n} on ${s}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(steps)(
    'loss step %i: text on its own tint >= 4.5:1; tint is visible against the surface',
    (n) => {
      const bg = p[`--hs-loss-${n}-bg`] ?? '';
      expect(contrast(p[`--hs-loss-${n}-text`] ?? '', bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p[`--hs-loss-${n}`] ?? '', bg), 'badge border').toBeGreaterThanOrEqual(3);
    },
  );

  it('ramps are luminance-monotonic (strictly darker = worse)', () => {
    for (const suffix of ['', '-text']) {
      const l = steps.map((n) => lum(p[`--hs-loss-${n}${suffix}`] ?? ''));
      for (let i = 1; i < l.length; i++)
        expect(l[i], `${mode}${suffix} ${i}`).toBeLessThan(l[i - 1] ?? 0);
    }
  });

  it('core text / control pairs meet AA', () => {
    const surface = p['--hs-fb-surface'] ?? '';
    for (const t of ['text', 'text-subtle', 'text-subtlest', 'link']) {
      expect(contrast(p[`--hs-fb-${t}`] ?? '', surface), t).toBeGreaterThanOrEqual(4.5);
    }
    expect(
      contrast(p['--hs-fb-border-input'] ?? '', surface),
      'input border',
    ).toBeGreaterThanOrEqual(3);
    expect(contrast(p['--hs-fb-focus'] ?? '', surface), 'focus ring').toBeGreaterThanOrEqual(3);
    expect(contrast(p['--hs-fb-on-brand'] ?? '', p['--hs-fb-brand'] ?? '')).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      contrast(p['--hs-fb-on-brand'] ?? '', p['--hs-fb-brand-hover'] ?? ''),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(p['--hs-fb-on-danger'] ?? '', p['--hs-fb-danger'] ?? ''),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(p['--hs-fb-on-danger'] ?? '', p['--hs-fb-danger-hover'] ?? ''),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrast(p['--hs-fb-text'] ?? '', p['--hs-fb-neutral'] ?? '')).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(
      contrast(p['--hs-fb-text'] ?? '', p['--hs-fb-neutral-hover'] ?? ''),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(p['--hs-fb-text'] ?? '', p['--hs-fb-surface-raised'] ?? ''),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(p['--hs-fb-text-subtle'] ?? '', p['--hs-fb-surface-sunken'] ?? ''),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrast(p['--hs-fb-text'] ?? '', p['--hs-fb-surface-overlay'] ?? ''),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it.each(['info', 'success', 'warning', 'danger'])(
    '%s tone: text >= 4.5 and icon >= 3 on its background',
    (tone) => {
      const bg = p[`--hs-fb-${tone}-bg`] ?? '';
      expect(contrast(p[`--hs-fb-${tone}-text`] ?? '', bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p[`--hs-fb-${tone}-icon`] ?? '', bg)).toBeGreaterThanOrEqual(3);
    },
  );
});

describe('structure', () => {
  it('the prefers-color-scheme block is identical to the explicit dark block', () => {
    const norm = (s: string): string[] =>
      s
        .split(';')
        .map((l) => l.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .sort();
    expect(norm(autoBody)).toEqual(norm(darkBody));
  });
  it('dark overrides every fallback colour and loss token defined for light', () => {
    const darkOwn = vars(darkBody);
    for (const key of Object.keys(light)) expect(darkOwn, key).toHaveProperty(key);
  });
  it('declares focus ring >= 2px, 24px target, system fonts and reduced-motion/forced-colors in base', () => {
    expect(css).toContain('--hs-focus-ring-width: 2px');
    expect(css).toContain('--hs-target-min: 24px');
    expect(css).toMatch(/-apple-system/);
    expect(css).not.toMatch(/https?:|@import|url\(/);
    const base = read('base.css');
    expect(base).toContain('prefers-reduced-motion: reduce');
    expect(base).toContain('forced-colors: active');
    expect(base).toContain(':focus-visible');
  });
});
