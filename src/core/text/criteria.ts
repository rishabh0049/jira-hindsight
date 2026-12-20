/**
 * "Does this text look like acceptance criteria?" (plan/04 §3 step 3).
 *
 * Reference semantics are the plan's regex
 *   /acceptance criteria|\bgiven\b.+\bwhen\b.+\bthen\b|definition of done/is
 * but evaluated in LINEAR time: the literal regex backtracks quadratically on inputs such as 6 000 repetitions of
 * "given", and the text here is attacker/user controlled (a Jira description). The equivalence with the reference
 * regex is covered by a property test (tests/unit/core/text/criteria.test.ts).
 */

const PHRASES: readonly string[] = ['acceptance criteria', 'definition of done'];

/** Texts longer than this are scanned only up to the limit (Jira caps text fields near 32 KiB anyway). */
const MAX_SCAN = 200_000;

const GIVEN = /\bgiven\b/g;
const WHEN = /\bwhen\b/g;
const THEN = /\bthen\b/g;

/** End index of the first whole-word match at or after `from`, or -1. */
function findWordEnd(re: RegExp, text: string, from: number): number {
  re.lastIndex = from;
  const m = re.exec(text);
  return m === null ? -1 : m.index + m[0].length;
}

export function hasAcceptanceCriteria(text: string): boolean {
  if (typeof text !== 'string' || text.length === 0) return false;
  const lower = (text.length > MAX_SCAN ? text.slice(0, MAX_SCAN) : text).toLowerCase();
  for (const phrase of PHRASES) {
    if (lower.includes(phrase)) return true;
  }
  // given .+ when .+ then : each `.+` needs at least one character, hence the `+ 1` on the next search start.
  const givenEnd = findWordEnd(GIVEN, lower, 0);
  if (givenEnd < 0) return false;
  const whenEnd = findWordEnd(WHEN, lower, givenEnd + 1);
  if (whenEnd < 0) return false;
  return findWordEnd(THEN, lower, whenEnd + 1) >= 0;
}
