import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import { hasAcceptanceCriteria } from '@/core/text';

/** The plan's reference regex (plan/04 §3 step 3). */
const REFERENCE = /acceptance criteria|\bgiven\b.+\bwhen\b.+\bthen\b|definition of done/is;

describe('hasAcceptanceCriteria', () => {
  it('detects the three AC shapes from the plan', () => {
    expect(hasAcceptanceCriteria('Acceptance Criteria:\n- it works')).toBe(true);
    expect(hasAcceptanceCriteria('DEFINITION OF DONE is tests green')).toBe(true);
    expect(
      hasAcceptanceCriteria('Given a user, when they log in, then they see the dashboard'),
    ).toBe(true);
    expect(hasAcceptanceCriteria('Given a cart\nWhen I pay\nThen an order exists')).toBe(true); // across lines
  });

  it('rejects text without them', () => {
    expect(hasAcceptanceCriteria('')).toBe(false);
    expect(hasAcceptanceCriteria('Just do the thing')).toBe(false);
    expect(hasAcceptanceCriteria('Given the context when ready')).toBe(false); // missing "then"
    expect(hasAcceptanceCriteria('then when given')).toBe(false); // wrong order
    expect(hasAcceptanceCriteria('forgiven whenever authenticate')).toBe(false); // no whole words
    expect(hasAcceptanceCriteria(undefined as unknown as string)).toBe(false);
    expect(hasAcceptanceCriteria(5 as unknown as string)).toBe(false);
  });

  it('Given/When/Then needs a gap between the words and the words in that order', () => {
    expect(hasAcceptanceCriteria('givenXwhenYthenZ')).toBe(false);
    expect(hasAcceptanceCriteria('given a when b then c')).toBe(true);
    expect(hasAcceptanceCriteria('when given then later')).toBe(false);
  });

  it('requires at least one character between the Given/When/Then words (regex `.+` semantics)', () => {
    expect(hasAcceptanceCriteria('given when then')).toBe(true);
    expect(hasAcceptanceCriteria('given,when;then')).toBe(true);
    expect(REFERENCE.test('given,when;then')).toBe(true);
  });

  it('runs in linear time on adversarial input (the reference regex is quadratic here)', () => {
    const hostile = 'given '.repeat(30_000); // no "when"/"then": worst case for the reference regex
    const start = performance.now();
    expect(hasAcceptanceCriteria(hostile)).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('only scans a bounded prefix of enormous texts', () => {
    const late = `${'x '.repeat(150_000)}acceptance criteria`;
    expect(hasAcceptanceCriteria(late)).toBe(false);
    expect(hasAcceptanceCriteria(`acceptance criteria ${'x '.repeat(150_000)}`)).toBe(true);
  });

  it('property: equivalent to the plan regex on word soups', async () => {
    const word = fc.constantFrom(
      'given',
      'when',
      'then',
      'Given',
      'WHEN',
      'acceptance',
      'criteria',
      'definition',
      'of',
      'done',
      'x',
      'forgiven',
      'whenever',
      'then.',
      ',',
      '\n',
    );
    const sep = fc.constantFrom(' ', '', '  ', '\n', ', ', '-');
    await checkProperty(
      fc.property(fc.array(fc.tuple(word, sep), { maxLength: 14 }), (parts) => {
        const text = parts.map(([w, s]) => `${w}${s}`).join('');
        expect(hasAcceptanceCriteria(text)).toBe(REFERENCE.test(text));
      }),
      { numRuns: 1500 },
    );
  });
});
