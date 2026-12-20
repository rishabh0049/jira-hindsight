import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkProperty } from '@tests/support/prop';
import { adf } from '@tests/support/builders';
import { adfToText } from '@/core/text';

describe('adfToText (EC-17)', () => {
  it('renders paragraphs, headings and hard breaks with newline separation', () => {
    const doc = adf.doc(
      adf.heading('Title'),
      adf.p('first', adf.hardBreak(), adf.text('second')),
      adf.p('third'),
    );
    expect(adfToText(doc)).toBe('Title\nfirst\nsecond\nthird\n');
  });

  it('flattens nested lists, panels, tables and inline marks', () => {
    const doc = adf.doc(
      adf.bulletList('a', 'b'),
      { type: 'panel', attrs: { panelType: 'info' }, content: [adf.p('panel text')] },
      {
        type: 'table',
        content: [
          {
            type: 'tableRow',
            content: [
              { type: 'tableHeader', content: [adf.p('h1')] },
              { type: 'tableCell', content: [adf.p('c1')] },
            ],
          },
        ],
      },
      adf.p({ type: 'text', text: 'bold', marks: [{ type: 'strong' }] }),
    );
    const text = adfToText(doc);
    for (const piece of ['a', 'b', 'panel text', 'h1', 'c1', 'bold']) expect(text).toContain(piece);
  });

  it('skips code blocks and block quotes in prose mode but keeps surrounding text separated', () => {
    const doc = adf.doc(
      adf.p('before'),
      adf.codeBlock('why does this throw?'),
      adf.blockquote(adf.p('quoted earlier: is it ok?')),
      adf.p('after'),
    );
    const text = adfToText(doc);
    expect(text).not.toContain('why does this throw');
    expect(text).not.toContain('quoted earlier');
    expect(text.split('\n').filter((l) => l !== '')).toEqual(['before', 'after']);
  });

  it('skips inline cards (URLs), mentions, emoji, media, status and dates in prose mode', () => {
    const doc = adf.doc(
      adf.p(
        'see ',
        adf.inlineCard('https://example.com/a?b=c'),
        ' ping ',
        adf.mention('acc-1', '@Secret Name'),
        { type: 'emoji', attrs: { shortName: ':smile:', text: '😄' } },
        { type: 'status', attrs: { text: 'DONE?' } },
        { type: 'date', attrs: { timestamp: '1700000000000' } },
        { type: 'mediaInline', attrs: { id: 'x' } },
        { type: 'inlineExtension', attrs: { text: 'macro?' } },
      ),
      { type: 'blockCard', attrs: { url: 'https://example.com/block' } },
      { type: 'embedCard', attrs: { url: 'https://example.com/embed' } },
    );
    const text = adfToText(doc);
    expect(text).not.toMatch(/example\.com|Secret Name|smile|DONE|macro|1700000000000/);
    expect(text).toContain('see ');
  });

  it('full mode keeps code, quotes, card URLs and mention text (length measurement)', () => {
    const doc = adf.doc(
      adf.p('x', adf.inlineCard('https://e.com/u'), adf.mention('id', '@Bob')),
      adf.codeBlock('snippet'),
      adf.blockquote(adf.p('quoted')),
      { type: 'blockCard', attrs: { url: 'https://e.com/b' } },
    );
    const text = adfToText(doc, { full: true });
    for (const piece of ['https://e.com/u', '@Bob', 'snippet', 'quoted', 'https://e.com/b']) {
      expect(text).toContain(piece);
    }
    expect(adfToText(doc, { full: false })).not.toContain('snippet');
    expect(adfToText(doc, {})).not.toContain('snippet');
  });

  it('full mode tolerates cards/mentions without usable attrs', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'inlineCard' },
        { type: 'inlineCard', attrs: null },
        { type: 'inlineCard', attrs: { url: 42 } },
        { type: 'mention', attrs: { text: ['x'] } },
        { type: 'text', text: 'ok' },
      ],
    };
    expect(adfToText(doc, { full: true })).toBe('ok');
  });

  it('plain strings pass through unchanged; null/undefined are empty', () => {
    expect(adfToText('plain text?')).toBe('plain text?');
    expect(adfToText('')).toBe('');
    expect(adfToText(null)).toBe('');
    expect(adfToText(undefined)).toBe('');
  });

  it('accepts bare fragments and arrays of nodes', () => {
    expect(adfToText(adf.p('frag'))).toBe('frag\n');
    expect(adfToText([adf.p('a'), adf.p('b')])).toBe('a\nb\n');
    expect(adfToText({ type: 'text', text: 'just text' })).toBe('just text');
    expect(adfToText(['loose', 'strings'])).toBe('loosestrings');
  });

  it('tolerates junk without throwing', () => {
    const junk: unknown[] = [
      42,
      true,
      Symbol.for('x'),
      () => 1,
      {},
      { type: 42, content: 'nope' },
      { type: 'text', text: 42 },
      { type: 'paragraph', content: null },
      { type: 'paragraph', content: [null, undefined, 3, { type: 'text' }] },
      { type: 'doc', content: [{ type: 'doc', content: 'x' }] },
    ];
    for (const j of junk) expect(typeof adfToText(j)).toBe('string');
    expect(adfToText({ type: 'paragraph', content: [null, 3, { type: 'text', text: 'ok' }] })).toBe(
      'ok\n',
    );
  });

  it('bounds recursion depth (hostile nesting does not overflow the stack)', () => {
    let node: Record<string, unknown> = { type: 'text', text: 'deep' };
    for (let i = 0; i < 20_000; i += 1) node = { type: 'blockquote', content: [node] };
    expect(() => adfToText(node, { full: true })).not.toThrow();
    expect(adfToText(node, { full: true })).not.toContain('deep'); // beyond MAX_DEPTH: dropped, not crashed
    let shallow: Record<string, unknown> = { type: 'text', text: 'deep' };
    for (let i = 0; i < 30; i += 1) shallow = { type: 'blockquote', content: [shallow] };
    expect(adfToText(shallow, { full: true })).toContain('deep');
  });

  it('bounds output size', () => {
    const big = 'x'.repeat(100_000);
    const doc = adf.doc(...Array.from({ length: 30 }, () => adf.p(big)));
    const out = adfToText(doc);
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThanOrEqual(1_000_000 + big.length);
  });

  it('property: total on arbitrary JSON', async () => {
    await checkProperty(
      fc.property(fc.jsonValue(), fc.boolean(), (value, full) => {
        expect(typeof adfToText(value, { full })).toBe('string');
      }),
    );
  });
});
