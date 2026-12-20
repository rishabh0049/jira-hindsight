/**
 * Atlassian Document Format → plain text (plan/04 §3 step 5).
 *
 * The text produced here exists only in memory while `normalizeIssue` measures it (length, AC regex, question count);
 * it is never stored. The walker is total: any input (null, strings, arrays, malformed / hostile nesting) yields a
 * string and never throws.
 *
 * Default ("prose") mode skips what must not be treated as the author's own words when counting questions:
 *   - `codeBlock` and text carrying the inline `code` mark (stack traces, snippets, `a ? b : c`, `x?.y` all contain `?`)
 *   - `blockquote` (quoted earlier messages)
 *   - cards / embeds / mentions / emoji / media (URLs, display names)
 * `full` mode keeps code, quotes, card URLs and mention text, because for *measuring a description's length* all of
 * it is content — and the changelog's plain-text `fromString`/`toString` of the same description includes it too.
 */

export interface AdfTextOptions {
  /** Include code blocks, block quotes, card URLs and mention text (length measurement). Default false. */
  full?: boolean;
}

/** Recursion guard (hostile nesting) and output budget (a Jira text field tops out around 32 KiB). */
const MAX_DEPTH = 64;
const MAX_CHARS = 1_000_000;

/** Block-level nodes end with a newline so that sentence splitting sees paragraph boundaries. */
const BLOCK_TYPES: ReadonlySet<string> = new Set([
  'paragraph',
  'heading',
  'listItem',
  'taskItem',
  'decisionItem',
  'tableRow',
  'panel',
  'expand',
  'nestedExpand',
  'layoutSection',
  'layoutColumn',
  'blockquote',
  'codeBlock',
  'mediaSingle',
  'mediaGroup',
  'rule',
]);

/** Nodes whose subtree never contributes prose text. */
const PROSE_SKIPPED: ReadonlySet<string> = new Set([
  'codeBlock',
  'blockquote',
  'inlineCard',
  'blockCard',
  'embedCard',
  'mention',
  'emoji',
  'media',
  'mediaInline',
  'status',
  'date',
  'extension',
  'inlineExtension',
  'bodiedExtension',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `true` when a text node carries the inline-`code` mark (`marks: [{ type: 'code' }]`). */
function hasCodeMark(node: Record<string, unknown>): boolean {
  const marks = node.marks;
  return Array.isArray(marks) && marks.some((m) => isRecord(m) && m.type === 'code');
}

function attrString(node: Record<string, unknown>, key: string): string {
  const attrs = node.attrs;
  if (!isRecord(attrs)) return '';
  const v = attrs[key];
  return typeof v === 'string' ? v : '';
}

interface Sink {
  parts: string[];
  size: number;
}

function emit(sink: Sink, s: string): void {
  if (s.length === 0 || sink.size >= MAX_CHARS) return;
  sink.parts.push(s);
  sink.size += s.length;
}

function walk(node: unknown, sink: Sink, full: boolean, depth: number): void {
  if (sink.size >= MAX_CHARS || depth > MAX_DEPTH) return;
  if (typeof node === 'string') {
    emit(sink, node);
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node as readonly unknown[]) walk(child, sink, full, depth + 1);
    return;
  }
  if (!isRecord(node)) return;

  const type = typeof node.type === 'string' ? node.type : '';
  if (type === 'text') {
    if (typeof node.text !== 'string') return;
    // Inline code is a MARK on a text node in ADF (not a node of its own): it is not the author's prose.
    emit(sink, !full && hasCodeMark(node) ? ' ' : node.text);
    return;
  }
  if (type === 'hardBreak') {
    emit(sink, '\n');
    return;
  }
  if (!full && PROSE_SKIPPED.has(type)) {
    // Block-level skipped nodes still separate the surrounding text.
    if (BLOCK_TYPES.has(type)) emit(sink, '\n');
    return;
  }
  if (full) {
    if (type === 'inlineCard' || type === 'blockCard' || type === 'embedCard') {
      emit(sink, attrString(node, 'url'));
    } else if (type === 'mention') {
      emit(sink, attrString(node, 'text'));
    }
  }
  const content = node.content;
  if (Array.isArray(content)) {
    for (const child of content as readonly unknown[]) walk(child, sink, full, depth + 1);
  }
  if (BLOCK_TYPES.has(type) || type === 'tableCell' || type === 'tableHeader') {
    emit(sink, type === 'tableCell' || type === 'tableHeader' ? ' ' : '\n');
  }
}

/** Renders an ADF document (or plain string / fragment / junk) to text. Never throws. */
export function adfToText(node: unknown, options?: AdfTextOptions): string {
  if (typeof node === 'string') return node;
  if (node === null || node === undefined) return '';
  const sink: Sink = { parts: [], size: 0 };
  walk(node, sink, options?.full === true, 0);
  return sink.parts.join('');
}
