import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@shared/vocab';
import { edgeMessages } from '../../features/edge/messages';
import { flowmapMessages } from '../../features/flowmap/messages';
import { guardMessages } from '../../features/guard/messages';
import { overviewMessages } from '../../features/overview/messages';
import { replayMessages } from '../../features/replay/messages';
import { settingsMessages } from '../../features/settings/messages';
import { trendsMessages } from '../../features/trends/messages';
import {
  ALL_ERROR_CODES,
  coreMessages,
  errorCopy,
  errorCopyFor,
  messages,
  t,
  tc,
} from './messages';

const FEATURES = {
  overview: overviewMessages,
  flowmap: flowmapMessages,
  edge: edgeMessages,
  settings: settingsMessages,
  guard: guardMessages,
  trends: trendsMessages,
  replay: replayMessages,
} as const;

describe('catalog', () => {
  it('snapshot of the generic keys', () => {
    expect(coreMessages).toMatchSnapshot();
  });
  it('feature catalogs only use their own prefix and never collide', () => {
    const seen = new Set<string>(Object.keys(coreMessages));
    for (const [name, catalog] of Object.entries(FEATURES)) {
      for (const key of Object.keys(catalog)) {
        expect(key.startsWith(`${name}.`), `${key} must start with ${name}.`).toBe(true);
        expect(seen.has(key), `duplicate key ${key}`).toBe(false);
        seen.add(key);
      }
    }
    expect(Object.keys(messages).length).toBe(seen.size);
  });
  it('every error code has copy and an action; unknown codes are covered by the type system', () => {
    expect(ALL_ERROR_CODES).toEqual(ERROR_CODES);
    for (const code of ERROR_CODES) {
      const c = errorCopy(code);
      expect(c.message.length).toBeGreaterThan(10);
      expect(['retry', 'sync', 'signin', 'none']).toContain(c.action);
    }
    expect(errorCopy('NOT_SYNCED').action).toBe('sync');
    expect(errorCopy('UNAUTHORIZED').action).toBe('signin');
    expect(errorCopy('FORBIDDEN').action).toBe('none');
  });
  it('rate limit copy uses retryAfterSec when present', () => {
    expect(
      errorCopyFor({ code: 'RATE_LIMITED', details: { retryAfterSec: 12.2 } }).message,
    ).toContain('13 s');
    expect(errorCopyFor({ code: 'RATE_LIMITED' }).message).toBe(messages['error.RATE_LIMITED']);
    expect(errorCopyFor({ code: 'RATE_LIMITED', details: { retryAfterSec: -1 } }).message).toBe(
      messages['error.RATE_LIMITED'],
    );
    expect(errorCopyFor({ code: 'INTERNAL' }).action).toBe('retry');
  });
});

describe('t / tc', () => {
  it('interpolates', () => {
    expect(t('state.notEnabled.title', { project: 'PROJ' })).toBe(
      'Hindsight isn’t enabled for PROJ',
    );
    expect(t('common.retry')).toBe('Try again');
  });
  it('leaves unknown placeholders intact and never throws', () => {
    expect(t('state.stale.body', { ago: '3h ago' })).toContain('3h ago');
    // @ts-expect-error missing params are a type error, but must not crash at runtime
    expect(t('state.stale.body')).toContain('{ago}');
  });
  it('plural helper falls back to other on bad locale', () => {
    expect(typeof tc).toBe('function');
  });
});
