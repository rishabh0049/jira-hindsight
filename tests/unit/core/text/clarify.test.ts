import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import { adf } from '@tests/support/builders';
import { CONSTANTS } from '@/core/constants';
import {
  adfToText,
  buildLexiconRegex,
  countQuestions,
  escapeRegex,
  lexiconFor,
  MAX_EXTRA_TERM_LENGTH,
  MAX_EXTRA_TERMS,
  stripNonProse,
} from '@/core/text';

describe('countQuestions — question marks', () => {
  it('counts sentences that end in ?, ？ or ؟', () => {
    expect(countQuestions('Is this ready?')).toBe(1);
    expect(countQuestions('これは準備できていますか？')).toBe(1);
    expect(countQuestions('هل هذا جاهز؟')).toBe(1);
    expect(countQuestions('Is this ready? Who owns it? When ships it?')).toBe(3);
  });

  it('counts a trailing mixed run such as "?!" once, and counts newline-separated questions', () => {
    expect(countQuestions('What?!')).toBe(1);
    expect(countQuestions('Really??')).toBe(1);
    expect(countQuestions('first thing?\nsecond thing?\nthird thing')).toBe(2);
  });

  it('counts the Spanish inverted mark', () => {
    expect(countQuestions('¿Qué pasa con esto')).toBe(1);
    expect(countQuestions('¿Qué pasa con esto?')).toBe(1); // still one sentence
  });

  it('NFKC-normalises comment text so compatibility characters still count', () => {
    expect(countQuestions('Is this ready\uFF1F')).toBe(1); // full-width ?
    expect(countQuestions('\uFF43an you clarify the scope.')).toBe(1); // full-width c + lexicon
  });

  it('does not count statements, empty text or sentence-less punctuation', () => {
    expect(countQuestions('All good. Shipping today!')).toBe(0);
    expect(countQuestions('')).toBe(0);
    expect(countQuestions('   \n  ')).toBe(0);
    expect(countQuestions('?')).toBe(0);
    expect(countQuestions('???')).toBe(0);
    expect(countQuestions('...?')).toBe(0);
    expect(countQuestions(undefined as unknown as string)).toBe(0);
    expect(countQuestions(12 as unknown as string)).toBe(0);
  });

  it('only a sentence that ENDS with ? counts, not one that merely contains it', () => {
    expect(countQuestions('why? because it is late')).toBe(1); // "why?" is its own sentence
    expect(countQuestions('is that so? yes')).toBe(1);
    expect(countQuestions('see v1.2.3 for details')).toBe(0);
    expect(countQuestions('does it work in 1.2?')).toBe(1); // dots split the sentence; only the last piece ends in ?
  });

  it('returns 0 for non-strings (does not throw)', () => {
    expect(countQuestions(undefined as unknown as string)).toBe(0);
    expect(countQuestions(5 as unknown as string)).toBe(0);
  });

  it('only scans a bounded prefix of enormous comments', () => {
    const late = `${'word '.repeat(30_000)}Is this ready?`;
    expect(countQuestions(late)).toBe(0);
    expect(countQuestions(`Is this ready? ${'word '.repeat(30_000)}`)).toBe(1);
  });

  it('caps at MAX_QUESTIONS (5)', () => {
    const text = Array.from({ length: 12 }, (_, i) => `question ${i}?`).join(' ');
    expect(countQuestions(text)).toBe(CONSTANTS.MAX_QUESTIONS);
    expect(CONSTANTS.MAX_QUESTIONS).toBe(5);
  });
});

describe('countQuestions — stripping (EC-17)', () => {
  it('ignores question marks inside URLs', () => {
    expect(countQuestions('see https://example.com/search?q=1&x=2 for details')).toBe(0);
    expect(countQuestions('docs at www.example.com/a?b=c now')).toBe(0);
    expect(countQuestions('ftp://host/file?x')).toBe(0);
    expect(countQuestions('Is https://example.com/x?y=1 the right link?')).toBe(1);
  });

  it('ignores inline code and fenced code (including unterminated and tilde fences)', () => {
    expect(countQuestions('call `foo(x ?? y)?` then done')).toBe(0);
    expect(countQuestions('before\n```js\nconst a = b ? c : d?\nwhat is this?\n```\nafter')).toBe(
      0,
    );
    expect(countQuestions('before\n```\nstack trace why?\nstill code?')).toBe(0); // unterminated fence swallows the rest
    expect(countQuestions('~~~\nx?\n~~~\nreal question?')).toBe(1);
  });

  it('stripNonProse leaves prose around removed regions', () => {
    const out = stripNonProse('a `b` c https://x.y/z? d ```e``` f');
    expect(out).not.toMatch(/b|x\.y|e/);
    expect(out).toContain('a');
    expect(out).toContain('f');
  });

  it('works end to end on ADF: quotes, code, cards and mentions do not count (EC-17)', () => {
    const body = adf.doc(
      adf.blockquote(adf.p('did you test this?')),
      adf.codeBlock('select * from t where a = ?'),
      adf.p('see ', adf.inlineCard('https://example.com/a?b=1'), ' thanks'),
      adf.p(adf.mention('acc', '@Someone'), ' can you take a look?'),
    );
    expect(countQuestions(adfToText(body))).toBe(1);
  });

  it('bounds the amount of text examined', () => {
    const text = `${'x. '.repeat(40_000)}late question?`;
    expect(countQuestions(text)).toBe(0); // beyond the examined prefix
    expect(countQuestions(`early question? ${'x. '.repeat(40_000)}`)).toBe(1);
  });
});

describe('countQuestions — lexicon (EC-22)', () => {
  it.each([
    'Please clarify the scope.',
    'Needs clarification from product.',
    'The requirement is unclear.',
    'This is not clear to me.',
    'what do you mean by done.',
    'Could you confirm the date.',
    'can you explain the flow.',
    'Can you share the doc.',
    'any update on this.',
    'Any info on the root cause.',
    'which env is this on.',
    'which version are we targeting.',
    'do we have a design.',
    'where is the spec.',
    'where are the logs.',
    'how should we handle errors.',
    'I am not sure about this.',
    'a bit confused here.',
    'The mockup is missing.',
  ])('statement "%s" counts as a clarification', (text) => {
    expect(countQuestions(text)).toBe(1);
  });

  it('is case-insensitive, whitespace-tolerant and respects word boundaries', () => {
    expect(countQuestions('NOT   CLEAR to me')).toBe(1);
    expect(countQuestions('This is Unclear.')).toBe(1);
    expect(countQuestions('We are unclearly lost.')).toBe(0); // "unclear" inside a longer word
    expect(countQuestions('Nothing missing_value here')).toBe(0); // "_" is a word char
    expect(countQuestions('The submissions are fine.')).toBe(0);
  });

  it('counts a sentence once even when it both ends in ? and matches the lexicon', () => {
    expect(countQuestions('Where is the spec?')).toBe(1);
  });

  it('supports pluggable extra lexicon terms, including non-ASCII ones', () => {
    expect(countQuestions('necesito aclaración del alcance.')).toBe(0);
    expect(countQuestions('necesito aclaración del alcance.', ['aclaración'])).toBe(1);
    expect(countQuestions('Bitte klären wir das.', ['bitte klären'])).toBe(1);
    expect(countQuestions('please advise soon.', ['Please   Advise'])).toBe(1);
    expect(countQuestions("it isn't obvious", ["isn't obvious"])).toBe(1);
  });

  it('extra terms are escaped: regex metacharacters never act as syntax', () => {
    const evil = ['(a+)+$', '.*', '[x', '\\', '|', 'a{1,', '^start'];
    expect(() => buildLexiconRegex(evil)).not.toThrow();
    expect(countQuestions('totally normal sentence.', evil)).toBe(0);
    expect(countQuestions('he said (a+)+$ literally.', evil)).toBe(1);
    // sentence splitting happens before matching, so literal terminators are tested on the regex itself
    const re = buildLexiconRegex(evil);
    expect(re.test('wildcard .* here')).toBe(true);
    expect(re.test('wildcard anything here')).toBe(false);
  });

  it('survives hostile lexicon input (non-strings, blanks, huge terms, too many terms) deterministically', () => {
    const hostile = [
      '',
      '   ',
      'x'.repeat(MAX_EXTRA_TERM_LENGTH + 1),
      42,
      null,
      undefined,
      {},
      'Dup',
      'dup',
    ] as unknown as string[];
    const re = buildLexiconRegex(hostile);
    expect(re.test('a dup here')).toBe(true);
    expect(re.test('x'.repeat(MAX_EXTRA_TERM_LENGTH + 1))).toBe(false);
    const many = Array.from(
      { length: MAX_EXTRA_TERMS + 50 },
      (_, i) => `term${String(i).padStart(4, '0')}`,
    );
    const big = buildLexiconRegex(many);
    expect(big.test('term0000')).toBe(true);
    expect(big.test(`term${String(MAX_EXTRA_TERMS + 10).padStart(4, '0')}`)).toBe(false); // beyond the cap
    expect(buildLexiconRegex(undefined as unknown as string[]).test('missing')).toBe(true);
  });

  it('lexicon regex is stateless (no g/y flag) and independent of extra-term order', () => {
    const a = buildLexiconRegex(['beta', 'alpha']);
    const b = buildLexiconRegex(['alpha', 'beta']);
    expect(a.source).toBe(b.source);
    expect(a.global || a.sticky).toBe(false);
    expect(a.test('alpha')).toBe(true);
    expect(a.test('alpha')).toBe(true); // repeated .test() does not flip because of lastIndex
  });

  it('lexiconFor caches by content and evicts when full', () => {
    expect(lexiconFor(undefined)).toBe(lexiconFor([]));
    expect(lexiconFor(['x'])).toBe(lexiconFor(['x']));
    expect(lexiconFor(['x'])).not.toBe(lexiconFor(['y']));
    const first = lexiconFor(['evict-0']);
    for (let i = 1; i < 40; i += 1) lexiconFor([`evict-${i}`]);
    expect(lexiconFor(['evict-0'])).not.toBe(first); // rebuilt after eviction, still equivalent
    expect(lexiconFor(['evict-0']).source).toBe(first.source);
    expect(lexiconFor('junk' as unknown as string[])).toBe(lexiconFor([]));
  });

  it('escapeRegex escapes syntax characters and leaves "-" alone (invalid escape in unicode mode)', () => {
    expect(escapeRegex('a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o/p')).toBe(
      'a\\.b\\*c\\+d\\?e\\^f\\$g\\{h\\}i\\(j\\)k\\|l\\[m\\]n\\\\o\\/p',
    );
    expect(escapeRegex('well-known')).toBe('well-known');
    expect(() => new RegExp(escapeRegex('x-y.z'), 'u')).not.toThrow();
  });
});

describe('countQuestions — properties', () => {
  it('result is an integer in [0, 5] for arbitrary text and lexicon', async () => {
    await checkProperty(
      fc.property(
        fc.string({ maxLength: 300 }),
        fc.array(fc.string({ maxLength: 12 }), { maxLength: 4 }),
        (text, extra) => {
          const n = countQuestions(text, extra);
          expect(Number.isInteger(n) && n >= 0 && n <= CONSTANTS.MAX_QUESTIONS).toBe(true);
        },
      ),
    );
  });

  it('is monotone: appending a question never lowers the count', async () => {
    await checkProperty(
      fc.property(fc.string({ maxLength: 120 }), (text) => {
        expect(countQuestions(`${text}\nIs this fine?`)).toBeGreaterThanOrEqual(
          countQuestions(text),
        );
      }),
    );
  });
});
