/**
 * Atlassian Document Format helpers: build realistic ADF bodies (paragraphs, code blocks, quotes, mentions…)
 * for Jira descriptions/comments, and render them back to plain text (what Jira puts in changelog strings).
 */

export interface AdfMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface AdfNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  text?: string;
  marks?: AdfMark[];
}

export interface AdfDoc {
  type: 'doc';
  version: 1;
  content: AdfNode[];
}

const text = (value: string, marks?: AdfMark[]): AdfNode =>
  marks === undefined ? { type: 'text', text: value } : { type: 'text', text: value, marks };

/**
 * @example
 * adf.doc(adf.paragraph('Could you clarify the scope?'), adf.codeBlock('const x = a ? b : c; // ?'))
 */
export const adf = {
  text,
  doc(...content: AdfNode[]): AdfDoc {
    return { type: 'doc', version: 1, content };
  },
  paragraph(value: string | AdfNode[]): AdfNode {
    if (typeof value !== 'string') return { type: 'paragraph', content: value };
    return value === ''
      ? { type: 'paragraph', content: [] }
      : { type: 'paragraph', content: [text(value)] };
  },
  heading(level: 1 | 2 | 3 | 4 | 5 | 6, value: string): AdfNode {
    return { type: 'heading', attrs: { level }, content: [text(value)] };
  },
  codeBlock(code: string, language?: string): AdfNode {
    return {
      type: 'codeBlock',
      ...(language === undefined ? {} : { attrs: { language } }),
      content: code === '' ? [] : [text(code)],
    };
  },
  blockquote(...content: AdfNode[]): AdfNode {
    return { type: 'blockquote', content };
  },
  bulletList(...items: string[]): AdfNode {
    return {
      type: 'bulletList',
      content: items.map((i) => ({ type: 'listItem', content: [adf.paragraph(i)] })),
    };
  },
  hardBreak(): AdfNode {
    return { type: 'hardBreak' };
  },
  mention(accountId: string, display: string): AdfNode {
    return { type: 'mention', attrs: { id: accountId, text: `@${display}` } };
  },
  inlineCard(url: string): AdfNode {
    return { type: 'inlineCard', attrs: { url } };
  },
  code(value: string): AdfNode {
    return text(value, [{ type: 'code' }]);
  },

  /**
   * Plain-text-ish authoring: blank-line separated paragraphs; ``` fences become code blocks; lines starting
   * with `> ` become a blockquote.
   */
  fromText(source: string): AdfDoc {
    const blocks: AdfNode[] = [];
    const lines = source.split('\n');
    let para: string[] = [];
    const flush = (): void => {
      if (para.length > 0) blocks.push(adf.paragraph(para.join(' ')));
      para = [];
    };
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      if (line.trim().startsWith('```')) {
        flush();
        const code: string[] = [];
        i += 1;
        while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
          code.push(lines[i] ?? '');
          i += 1;
        }
        blocks.push(adf.codeBlock(code.join('\n')));
      } else if (line.startsWith('> ')) {
        flush();
        blocks.push(adf.blockquote(adf.paragraph(line.slice(2))));
      } else if (line.trim() === '') {
        flush();
      } else {
        para.push(line.trim());
      }
    }
    flush();
    return adf.doc(...blocks);
  },
} as const;

/** Plain-text rendering used for changelog `fromString`/`toString` (blocks separated by newlines). */
export function adfToText(node: AdfDoc | AdfNode | string | null | undefined): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return 'text' in node ? (node.text ?? '') : '';
  if (node.type === 'mention') {
    const label =
      'attrs' in node ? (node.attrs as Record<string, unknown> | undefined)?.text : undefined;
    return typeof label === 'string' ? label : '';
  }
  if (node.type === 'hardBreak') return '\n';
  const children = node.content ?? [];
  const inner = children.map((c) => adfToText(c)).join('');
  switch (node.type) {
    case 'doc':
      return children.map((c) => adfToText(c)).join('\n');
    case 'paragraph':
    case 'heading':
    case 'codeBlock':
    case 'listItem':
      return inner;
    case 'bulletList':
    case 'orderedList':
    case 'blockquote':
      return children.map((c) => adfToText(c)).join('\n');
    default:
      return inner;
  }
}

const QUESTION_SENTENCES: readonly string[] = [
  'Could you clarify the expected behaviour here?',
  'Which environment should this be verified in?',
  'What do you mean by the second requirement?',
  'Do we have a design for the error state?',
  'Can you confirm the acceptance criteria are final?',
  'Where is the API contract documented?',
  'How should we handle existing customers?',
];

/**
 * Builds comment text containing exactly `n` question sentences (each ends with `?`), deterministic in `n`/`variant`.
 * @example questionText(2) // "Could you clarify …? Which environment …?"
 */
export function questionText(n: number, variant = 0): string {
  const parts: string[] = [];
  for (let i = 0; i < n; i += 1) {
    parts.push(QUESTION_SENTENCES[(i + variant) % QUESTION_SENTENCES.length] ?? 'Is this right?');
  }
  return parts.join(' ');
}

/** A statement-only comment (no question marks, no clarification vocabulary). */
export function statementText(variant = 0): string {
  const options = [
    'Picked this up and starting on the implementation now.',
    'Pushed the change to the feature branch, ready when you are.',
    'Thanks, that matches what I had in mind.',
    'Deployed to the test environment this morning.',
  ];
  return options[variant % options.length] ?? options[0] ?? 'Done.';
}
