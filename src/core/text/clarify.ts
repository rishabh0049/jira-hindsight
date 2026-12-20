/**
 * Heuristic "clarification asked" counter (plan/04 §3 `countQuestions`).
 *
 * A comment's text is cleaned (fenced code, inline code and URLs removed — all frequent sources of stray `?`),
 * split into sentences, and each sentence counts once when it
 *   - ends in `?` / `？` / `؟` (Latin, full-width, Arabic question marks; a trailing run such as `?!` counts), or
 *   - contains the Spanish inverted mark `¿`, or
 *   - matches the clarification lexicon (English default + admin-supplied extra terms).
 * The result is capped at `CONSTANTS.MAX_QUESTIONS` so that one very chatty comment cannot dominate a score.
 *
 * Known limits (documented, accepted): sarcasm / rhetorical questions count; languages without `?` and without a
 * configured lexicon term are under-counted; a sentence with no letter or digit ("?", "...") never counts.
 */
import { CONSTANTS } from '../constants';
import { lexiconFor } from './lexicon';

/** Bound on the text examined (a Jira comment is at most ~32 KiB; this only guards pathological inputs). */
const MAX_TEXT = 100_000;

const FENCED_CODE = /(?:```|~~~)[\s\S]*?(?:```|~~~|$)/g;
const INLINE_CODE = /`[^`\n]*`/g;
// A URL never ends in sentence punctuation: "Have you seen https://x.y/z?" keeps its "?" (the question), while a
// query string inside the URL ("…/z?a=1") is still removed with it. Linear time: a failed attempt can only scan the
// remainder of ONE whitespace-free token, and every later attempt starts at a literal scheme/`www.` prefix.
const URL = /\b(?:https?|ftp):\/\/\S*[^\s.,;:!?)\]}'"]|\bwww\.\S*[^\s.,;:!?)\]}'"]/gi;
const SENTENCE_SPLIT = /([.!?？؟\n]+)/;
const QUESTION_MARK = /[?？؟]/;
const HAS_CONTENT = /[\p{L}\p{N}]/u;

/** Removes the parts of a comment that are not the author's own prose. Exported for tests. */
export function stripNonProse(text: string): string {
  return text.replace(FENCED_CODE, '\n').replace(INLINE_CODE, ' ').replace(URL, ' ');
}

export function countQuestions(text: string, extraLexicon?: readonly string[]): number {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const cap = CONSTANTS.MAX_QUESTIONS;
  // NFKC folds compatibility characters (full-width Latin, ligatures) so `？` / lexicon terms still match.
  const cleaned = stripNonProse(text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) : text).normalize(
    'NFKC',
  );
  const lexicon = lexiconFor(extraLexicon);

  // split() with a capture group alternates [sentence, terminator, sentence, terminator, …, sentence].
  const parts = cleaned.split(SENTENCE_SPLIT);
  let count = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const sentence = parts[i];
    if (sentence === undefined || !HAS_CONTENT.test(sentence)) continue;
    const terminator = parts[i + 1] ?? '';
    if (QUESTION_MARK.test(terminator) || sentence.includes('¿') || lexicon.test(sentence)) {
      count += 1;
      if (count >= cap) return cap;
    }
  }
  return count;
}
