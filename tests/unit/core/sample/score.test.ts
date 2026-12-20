import { describe, expect, it } from 'vitest';
import { sampleScore } from '@/core/sample';

describe('sampleScore — internal copy pinned to plan/04 §7 goldens (G-SC)', () => {
  const table: [string, Parameters<typeof sampleScore>[0], number][] = [
    ['{}', { signals: [], questions: 0, reassignCount: 0 }, 0],
    ['clarify q=1', { signals: ['clarify'], questions: 1, reassignCount: 0 }, 15],
    ['clarify q=1 + scope', { signals: ['clarify', 'scope'], questions: 1, reassignCount: 0 }, 30],
    ['bounce', { signals: ['bounce'], questions: 0, reassignCount: 0 }, 35],
    [
      'reopen+clarify q=3+scope+reassign 2+blocked',
      {
        signals: ['reopen', 'clarify', 'scope', 'reassign', 'blocked'],
        questions: 3,
        reassignCount: 2,
      },
      100,
    ],
    [
      'clarify q=2 + scope + reassign 1',
      { signals: ['clarify', 'scope', 'reassign'], questions: 2, reassignCount: 1 },
      45,
    ],
    [
      'reopen wins over bounce',
      { signals: ['bounce', 'reopen'], questions: 0, reassignCount: 0 },
      35,
    ],
    ['clarify cap .25', { signals: ['clarify'], questions: 5, reassignCount: 0 }, 25],
    [
      'sum capped at 100',
      {
        signals: ['bounce', 'clarify', 'scope', 'reassign', 'blocked', 'reopen'],
        questions: 5,
        reassignCount: 3,
      },
      100,
    ],
  ];
  for (const [name, facts, expected] of table) {
    it(`G-SC ${name} → ${expected}`, () => expect(sampleScore(facts)).toBe(expected));
  }
});
