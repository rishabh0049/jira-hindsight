import { describe, expect, it } from 'vitest';
import {
  buildLexiconRegex,
  countQuestions,
  DEFAULT_LEXICON_SOURCES,
  lexiconFor,
  MAX_EXTRA_TERM_LENGTH,
  MAX_EXTRA_TERMS,
  stripNonProse,
} from '@/core/text';

describe('stripNonProse — exact replacements', () => {
  it('code is replaced by a space (inline) or a newline (fenced), URLs by a space', () => {
    expect(stripNonProse('a `b` c')).toBe('a   c');
    expect(stripNonProse('x```y```z')).toBe('x\nz');
    expect(stripNonProse('x~~~y~~~z')).toBe('x\nz');
    expect(stripNonProse('see https://a.b/c now')).toBe('see   now');
    expect(stripNonProse('see www.a.b/c now')).toBe('see   now');
  });

  it('a URL never swallows the sentence punctuation that follows it', () => {
    expect(stripNonProse('seen https://a.b/c?')).toBe('seen  ?');
    expect(stripNonProse('see (https://a.b/c), ok.')).toBe('see ( ), ok.');
    expect(stripNonProse('https://a.b/c?x=1 done')).toBe('  done'); // an in-URL query string goes with the URL
    expect(stripNonProse('https://a.b/c?x=1.')).toBe(' .');
  });
});

describe('countQuestions — code and URLs next to prose', () => {
  it('removed fenced code separates the sentences on both sides (they do not fuse into one word)', () => {
    expect(countQuestions('unclear```x```missing')).toBe(2);
    expect(countQuestions('unclear~~~x~~~missing')).toBe(2);
  });

  it('removed inline code leaves a word boundary (a lexicon phrase next to it still matches)', () => {
    expect(countQuestions('Please`a`clarify')).toBe(1);
    expect(countQuestions('not`a`clear')).toBe(1);
  });

  it('a question that ENDS in a URL keeps its question mark', () => {
    expect(countQuestions('Have you seen https://example.com/design?')).toBe(1);
    expect(countQuestions('Is this still valid: www.example.com/doc?')).toBe(1);
    expect(countQuestions('Did you read ftp://host/readme?!')).toBe(1);
    expect(countQuestions('Can you check (https://example.com/x)?')).toBe(1);
  });

  it('…but a URL with a query string, or a URL followed by a plain full stop, is not a question', () => {
    expect(countQuestions('See https://example.com/search?q=1.')).toBe(0);
    expect(countQuestions('See https://example.com/a. Thanks.')).toBe(0);
    expect(countQuestions('See https://example.com/a, thanks')).toBe(0);
  });

  it('adversarial URL-ish input is processed in linear time', () => {
    const t0 = performance.now();
    countQuestions(`http://${'?'.repeat(90_000)}`);
    countQuestions('www.'.repeat(20_000));
    countQuestions('http://x'.repeat(10_000));
    countQuestions(`${'https://a.b/c?'.repeat(5_000)} end?`);
    expect(performance.now() - t0).toBeLessThan(2000);
  });

  it('text longer than the examined prefix is cut at exactly 100,000 characters', () => {
    const prefix = 'x'.repeat(99_998);
    expect(countQuestions(`${prefix}?`)).toBe(1); // 99,999 chars: whole
    expect(countQuestions(`${prefix}???`)).toBe(1);
    expect(countQuestions(`${prefix}ab?`)).toBe(0); // the "?" is character 100,001: beyond the prefix
  });
});

describe('extra lexicon terms — normalisation and limits', () => {
  it('a term is NFKC-normalised and whitespace-collapsed before matching', () => {
    expect(countQuestions('foo bar', ['ＦＯＯ\u3000ＢＡＲ'])).toBe(1); // full-width + ideographic space
    expect(countQuestions('foo   bar', ['foo bar'])).toBe(1);
    expect(countQuestions('FOO BAR', ['foo bar'])).toBe(1);
  });

  it('leading and trailing whitespace of a term is dropped (it must not demand surrounding whitespace)', () => {
    expect(countQuestions('foo', ['  foo  '])).toBe(1);
    expect(countQuestions('foo', ['\tfoo\n'])).toBe(1);
    expect(countQuestions('a foo b', ['  foo  '])).toBe(1);
  });

  it('blank, non-string and over-long terms are ignored; a blank term can never match everything', () => {
    expect(countQuestions('Hello, world.', ['', '   ', '\t'])).toBe(0);
    expect(countQuestions('Hello, world.', [null, 7, {}] as unknown as string[])).toBe(0);
    const longest = 'q'.repeat(MAX_EXTRA_TERM_LENGTH);
    expect(countQuestions(longest, [longest])).toBe(1);
    expect(countQuestions(`${longest}q`, [`${longest}q`])).toBe(0);
  });

  it('at most MAX_EXTRA_TERMS distinct terms are used (the first ones), duplicates ignoring case do not count', () => {
    const terms = Array.from(
      { length: MAX_EXTRA_TERMS + 1 },
      (_, i) => `zz${String(i).padStart(3, '0')}`,
    );
    const re = buildLexiconRegex(terms);
    expect(re.test(`zz${String(MAX_EXTRA_TERMS - 1).padStart(3, '0')}`)).toBe(true);
    expect(re.test(`zz${String(MAX_EXTRA_TERMS).padStart(3, '0')}`)).toBe(false);
    // 150 case-variants of ONE term use up exactly one slot of the budget
    const dupes = [
      ...Array.from({ length: 150 }, (_, i) => (i % 2 ? 'DUP' : 'dup')),
      ...terms.slice(0, MAX_EXTRA_TERMS),
    ];
    const dre = buildLexiconRegex(dupes);
    expect(dre.test('dup')).toBe(true);
    expect(dre.test('zz198')).toBe(true);
    expect(dre.test('zz199')).toBe(false);
  });

  it('the pattern is deterministic: no extras ⇒ the default alternation only; extras are sorted and de-duplicated', () => {
    const word = '[\\p{L}\\p{N}_]';
    const base = `(?<!${word})(?:${DEFAULT_LEXICON_SOURCES.join('|')})(?!${word})`;
    expect(buildLexiconRegex([]).source).toBe(base);
    expect(buildLexiconRegex(undefined as unknown as string[]).source).toBe(base);
    expect(buildLexiconRegex('oops' as unknown as string[]).source).toBe(base);
    const a = buildLexiconRegex(['beta', 'alpha', 'ALPHA', 'Beta']).source;
    expect(a).toBe(buildLexiconRegex(['alpha', 'beta']).source);
    expect(a.match(/alpha/gi)).toHaveLength(1);
    expect(a.match(/beta/gi)).toHaveLength(1);
    expect(a.indexOf('alpha')).toBeLessThan(a.indexOf('beta'));
  });

  it('only the FIRST spelling of a case-insensitive duplicate is kept', () => {
    const src = buildLexiconRegex(['Foo', 'foo', 'FOO']).source;
    expect(src.match(/foo/gi)).toHaveLength(1);
    expect(src).toContain('Foo');
  });
});

describe('lexiconFor cache', () => {
  it('empty/undefined lists share one entry; equal lists hit; the 17th distinct list evicts the oldest', () => {
    expect(lexiconFor(undefined)).toBe(lexiconFor([]));
    expect(lexiconFor(['same'])).toBe(lexiconFor(['same']));

    const lists = Array.from({ length: 17 }, (_, i) => [`cache-probe-${i}`]);
    const first = lexiconFor(lists[0]);
    for (let i = 1; i < 16; i += 1) lexiconFor(lists[i]);
    expect(lexiconFor(lists[0])).toBe(first); // 16 entries: nothing evicted yet
    lexiconFor(lists[16]); // 17th insertion
    expect(lexiconFor(lists[0])).not.toBe(first); // the oldest was evicted and rebuilt
    // evicted or not, a rebuilt regex is functionally identical
    expect(lexiconFor(lists[0]).source).toBe(first.source);
    expect(lexiconFor(lists[0]).test('see cache-probe-0 here')).toBe(true);
  });
});
