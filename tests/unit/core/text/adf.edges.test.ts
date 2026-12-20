import { describe, expect, it } from 'vitest';
import { adf } from '@tests/support/builders';
import { adfToText } from '@/core/text';

/** Exact-output tests: separators decide how sentences are split later, so they are behaviour, not detail. */
describe('adfToText — exact separators', () => {
  const table = {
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
  };

  it('table cells/headers end with a space, rows with a newline (cell text never fuses across cells)', () => {
    expect(adfToText(adf.doc(table))).toBe('h1\n c1\n \n');
    expect(adfToText(adf.doc(table), { full: true })).toBe('h1\n c1\n \n');
  });

  it('prose mode: a skipped BLOCK node still separates its neighbours, a skipped INLINE node does not', () => {
    expect(adfToText(adf.doc(adf.p('a'), adf.codeBlock('x?'), adf.p('b')))).toBe('a\n\nb\n');
    expect(adfToText(adf.doc(adf.p('a'), adf.blockquote(adf.p('q?')), adf.p('b')))).toBe(
      'a\n\nb\n',
    );
    expect(adfToText(adf.doc(adf.p('x', adf.inlineCard('https://e.com'), 'y')))).toBe('xy\n');
    expect(adfToText(adf.doc(adf.p('x', adf.mention('id', '@Bob'), 'y')))).toBe('xy\n');
    expect(
      adfToText(
        adf.doc(adf.p('x', { type: 'emoji', attrs: { text: '😄' } }, { type: 'date' }, 'y')),
      ),
    ).toBe('xy\n');
  });

  it('full mode: every card flavour contributes its URL, mentions their text, nothing else with `attrs.text`', () => {
    const doc = adf.doc(
      adf.p('x', adf.inlineCard('https://e.com/i'), adf.mention('id', '@Bob')),
      { type: 'blockCard', attrs: { url: 'https://e.com/b' } },
      { type: 'embedCard', attrs: { url: 'https://e.com/e' } },
      adf.p(
        { type: 'status', attrs: { text: 'LOZENGE' } },
        { type: 'emoji', attrs: { text: 'EMO' } },
      ),
    );
    expect(adfToText(doc, { full: true })).toBe(
      'xhttps://e.com/i@Bob\nhttps://e.com/bhttps://e.com/e\n',
    );
  });

  it('full mode: a card without a string url (or a mention without text) contributes nothing', () => {
    const doc = adf.doc(
      adf.p(
        'a',
        { type: 'inlineCard', attrs: { url: 42 } },
        { type: 'inlineCard' },
        { type: 'mention', attrs: 'nope' },
        'b',
      ),
    );
    expect(adfToText(doc, { full: true })).toBe('ab\n');
  });

  it('code blocks, quotes and card text are kept in full mode (they are content when measuring length)', () => {
    const doc = adf.doc(adf.codeBlock('code'), adf.blockquote(adf.p('quoted')));
    expect(adfToText(doc, { full: true })).toBe('code\nquoted\n\n');
    expect(adfToText(doc)).toBe('\n\n');
  });

  it('null / undefined / strings / junk', () => {
    expect(adfToText(null)).toBe('');
    expect(adfToText(undefined)).toBe('');
    expect(adfToText('plain')).toBe('plain');
    expect(adfToText(42)).toBe('');
    expect(adfToText(true)).toBe('');
    expect(adfToText({})).toBe('');
    expect(adfToText({ type: 'text', text: 9 })).toBe('');
    expect(adfToText({ type: 7, content: 'x' })).toBe('');
  });
});

describe('adfToText — resource limits', () => {
  /** `levels` nested paragraphs around one text node: the text sits at depth `levels`. */
  const nested = (levels: number): unknown => {
    let node: unknown = { type: 'text', text: 'deep' };
    for (let i = 0; i < levels; i += 1) node = { type: 'paragraph', content: [node] };
    return node;
  };

  it('content nested up to 64 levels deep is rendered, anything deeper is dropped', () => {
    expect(adfToText(nested(64)).startsWith('deep')).toBe(true);
    expect(adfToText(nested(65))).not.toContain('deep');
    expect(adfToText(nested(65))).toBe('\n'.repeat(65));
  });

  it('nested ARRAYS count towards the same depth limit (and never overflow the stack)', () => {
    const arrays = (levels: number): unknown => {
      let node: unknown = 'deep';
      for (let i = 0; i < levels; i += 1) node = [node];
      return node;
    };
    expect(adfToText(arrays(64))).toBe('deep');
    expect(adfToText(arrays(65))).toBe('');
    expect(adfToText(arrays(200_000))).toBe('');
    expect(adfToText(nested(200_000))).toBe('\n'.repeat(65)); // only the first 65 levels are visited
  });

  it('output is budgeted at 1,000,000 characters: text after the budget is exhausted is dropped', () => {
    const full = 'a'.repeat(1_000_000);
    const out = adfToText({
      type: 'doc',
      content: [
        { type: 'text', text: full },
        { type: 'text', text: 'x' },
      ],
    });
    expect(out.length).toBe(1_000_000);
    expect(out.endsWith('x')).toBe(false);
    // one character below the budget: the next node is still admitted (and may overshoot by its own length)
    const almost = adfToText([
      { type: 'text', text: 'a'.repeat(999_999) },
      { type: 'text', text: 'xy' },
    ]);
    expect(almost.length).toBe(1_000_001);
  });

  it('the budget also stops block separators: a paragraph that exactly fills it gets no trailing newline', () => {
    const doc = { type: 'paragraph', content: [{ type: 'text', text: 'a'.repeat(1_000_000) }] };
    expect(adfToText(doc).length).toBe(1_000_000);
    expect(adfToText(doc, { full: true }).length).toBe(1_000_000);
  });

  it('a wide, flat hostile document is processed in linear time', () => {
    const wide = {
      type: 'doc',
      content: Array.from({ length: 200_000 }, () => ({ type: 'hardBreak' })),
    };
    const t0 = performance.now();
    expect(adfToText(wide).length).toBe(200_000);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe('adfToText — inline code is a MARK, not a node', () => {
  const code = (text: string, ...otherMarks: unknown[]) => ({
    type: 'text',
    text,
    marks: [...otherMarks, { type: 'code' }],
  });

  it('prose mode replaces code-marked text by a single space; full mode keeps it', () => {
    const doc = adf.doc(adf.p('Use ', code('a ? b : c'), ' here'));
    expect(adfToText(doc)).toBe('Use   here\n');
    expect(adfToText(doc, { full: true })).toBe('Use a ? b : c here\n');
  });

  it('only the `code` mark counts, wherever it sits in the marks list; junk marks are ignored', () => {
    const plain = (marks: unknown) => adf.doc(adf.p({ type: 'text', text: 'T', marks }));
    expect(adfToText(adf.doc(adf.p(code('T', { type: 'strong' }))))).toBe(' \n');
    expect(adfToText(plain([{ type: 'code' }, { type: 'strong' }]))).toBe(' \n');
    expect(adfToText(plain([null, 5, 'code', { type: 'code' }]))).toBe(' \n');
    expect(adfToText(plain([{ type: 'strong' }, { type: 'em' }]))).toBe('T\n');
    expect(adfToText(plain([{ type: 'link', attrs: { href: 'https://x.y' } }]))).toBe('T\n');
    expect(adfToText(plain([]))).toBe('T\n');
    expect(adfToText(plain('code'))).toBe('T\n');
    expect(adfToText(plain({ type: 'code' }))).toBe('T\n');
    expect(adfToText(plain(null))).toBe('T\n');
  });

  it('a question mark inside inline code is not a question (optional chaining, ternaries, regexes)', async () => {
    const { countQuestions } = await import('@/core/text');
    for (const snippet of ['x?.y', 'a ? b : c', 'foo(x ?? y)', '/ab?c/', 'where a = ?']) {
      const doc = adf.doc(adf.p('Please look at ', code(snippet), ' when you can'));
      expect(countQuestions(adfToText(doc))).toBe(0);
    }
    const real = adf.doc(adf.p('Can ', code('x?.y'), ' be null?'));
    expect(countQuestions(adfToText(real))).toBe(1);
  });
});
