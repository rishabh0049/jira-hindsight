import { describe, expect, it, vi } from 'vitest';
import { appError, fail, ok } from '@shared/result';
import { ensureHindsightMock } from '../../tests/mocks/bridge';
import { CALL_TIMEOUT_MS, call, fetchIssueSummaries } from './bridge';

const mock = () => ensureHindsightMock();

describe('call', () => {
  it('returns the typed Result from the backend', async () => {
    const r = await call('getBootstrap', { projectKey: 'PROJ' });
    expect(r.success).toBe(true);
    expect(mock().calls[0]).toMatchObject({ name: 'getBootstrap', arg: { projectKey: 'PROJ' } });
  });
  it('passes backend failures through with code and retryable', async () => {
    mock().fail('getOverview', { code: 'RATE_LIMITED', details: { retryAfterSec: 9 } });
    const r = await call('getOverview', { projectKey: 'PROJ', mode: 'live' });
    expect(r).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED', retryable: true, details: { retryAfterSec: 9 } },
    });
  });
  it('never throws: rejection -> UPSTREAM retryable', async () => {
    mock().reject('getOverview');
    const r = await call('getOverview', { projectKey: 'PROJ', mode: 'live' });
    expect(r).toMatchObject({ success: false, error: { code: 'UPSTREAM', retryable: true } });
  });
  it('maps the bridge client rate limiter to RATE_LIMITED', async () => {
    mock().reject('getOverview', new Error('Resolver calls are rate limited at 500req/25s'));
    const r = await call('getOverview', { projectKey: 'PROJ', mode: 'live' });
    expect(r).toMatchObject({ success: false, error: { code: 'RATE_LIMITED' } });
  });
  it.each([
    undefined,
    null,
    'x',
    5,
    [],
    {},
    { success: 'yes' },
    { success: true },
    { success: false },
    { success: false, error: { code: 'WAT' } },
  ])('treats malformed response %j as UPSTREAM', async (value) => {
    mock().malformed('getOverview', value);
    const r = await call('getOverview', { projectKey: 'PROJ', mode: 'live' });
    expect(r).toMatchObject({ success: false, error: { code: 'UPSTREAM', retryable: true } });
  });
  it('accepts a failure without optional fields', async () => {
    mock().malformed('getOverview', { success: false, error: { code: 'NOT_SYNCED' } });
    const r = await call('getOverview', { projectKey: 'PROJ', mode: 'live' });
    expect(r).toMatchObject({
      success: false,
      error: { code: 'NOT_SYNCED', message: '', retryable: false },
    });
  });
  it('strips spoofing characters (bidi overrides, zero-width) from every string of a response', async () => {
    mock().malformed('getOverview', {
      success: true,
      data: { label: 'Re\u202Eview', nested: [{ name: 'a\u200Bb' }], n: 3 },
    });
    const r = await call('getOverview', { projectKey: 'PROJ', mode: 'live' });
    expect(r).toEqual(ok({ label: 'Review', nested: [{ name: 'ab' }], n: 3 }));
  });
  it('times out a hung invoke', async () => {
    vi.useFakeTimers();
    mock().setState('loading');
    const p = call('getOverview', { projectKey: 'PROJ', mode: 'live' });
    await vi.advanceTimersByTimeAsync(CALL_TIMEOUT_MS + 1);
    expect(await p).toMatchObject({ success: false, error: { code: 'UPSTREAM' } });
    vi.useRealTimers();
  });
  it('custom handlers can return success', async () => {
    mock().setHandler('markGuardSeen', () => ok({ ok: true as const }));
    expect(await call('markGuardSeen', { issueKey: 'PROJ-1', edgeId: 'build>review' })).toEqual(
      ok({ ok: true }),
    );
    mock().setHandler('purgeData', () => fail(appError('FORBIDDEN', 'x')));
    expect((await call('purgeData', { projectKey: 'PROJ', confirm: 'DELETE' })).success).toBe(
      false,
    );
  });
});

describe('fetchIssueSummaries', () => {
  it('returns visible issues in request order and drops invisible ones', async () => {
    const r = await fetchIssueSummaries(['PROJ-57', 'PROJ-41', 'PROJ-999']);
    expect(r.success && r.data.map((i) => i.key)).toEqual(['PROJ-57', 'PROJ-41']);
    expect(r.success && r.data[0]).toMatchObject({
      summary: 'Checkout page flickers on slow networks',
      status: 'Done',
    });
  });
  it('validates keys before they reach JQL (injection-safe) and dedupes', async () => {
    const r = await fetchIssueSummaries(['PROJ-41', 'PROJ-41', 'x) OR project = SECRET', '']);
    expect(r.success && r.data).toHaveLength(1);
    const jql = decodeURIComponent(mock().jiraCalls[0]?.path ?? '');
    expect(jql).toContain('key in (PROJ-41)');
    expect(jql).not.toContain('SECRET');
  });
  it('makes no request when there are no valid keys', async () => {
    expect(await fetchIssueSummaries(['nope'])).toEqual(ok([]));
    expect(mock().jiraCalls).toHaveLength(0);
  });
  it('falls back to per-key reads when JQL answers 400', async () => {
    mock().setJiraHandler((path: string) =>
      path.includes('search/jql')
        ? new Response('{}', { status: 400 })
        : path.includes('PROJ-41')
          ? new Response(
              JSON.stringify({
                key: 'PROJ-41',
                fields: { summary: 's', status: { name: 'Done' } },
              }),
              { status: 200 },
            )
          : new Response('{}', { status: 404 }),
    );
    const r = await fetchIssueSummaries(['PROJ-41', 'PROJ-42']);
    expect(r).toEqual(ok([{ key: 'PROJ-41', summary: 's', status: 'Done' }]));
  });
  it.each([
    [403, 'FORBIDDEN'],
    [401, 'FORBIDDEN'],
    [429, 'RATE_LIMITED'],
    [500, 'UPSTREAM'],
  ])('maps HTTP %i to %s', async (status, code) => {
    mock().setJiraHandler(() => new Response('{}', { status, headers: { 'retry-after': '3' } }));
    const r = await fetchIssueSummaries(['PROJ-41']);
    expect(r).toMatchObject({ success: false, error: { code } });
  });
  it('429 without a usable Retry-After defaults to 5 s', async () => {
    mock().setJiraHandler(() => new Response('{}', { status: 429 }));
    const r = await fetchIssueSummaries(['PROJ-41']);
    expect(r).toMatchObject({ success: false, error: { details: { retryAfterSec: 5 } } });
  });
  it('sanitises and caps summaries and statuses read from Jira (hostile text stays inert data)', async () => {
    mock().setJiraHandler(
      () =>
        new Response(
          JSON.stringify({
            issues: [
              {
                key: 'PROJ-41',
                fields: {
                  summary: `<img src=x onerror=alert(1)>\u202E${'x'.repeat(500)}`,
                  status: { name: `Do\u200Bne${'y'.repeat(500)}` },
                },
              },
            ],
          }),
          { status: 200 },
        ),
    );
    const r = await fetchIssueSummaries(['PROJ-41']);
    expect(r.success).toBe(true);
    if (!r.success) return;
    const [issue] = r.data;
    expect(issue?.summary.startsWith('<img src=x onerror=alert(1)>x')).toBe(true);
    expect(issue?.summary).not.toContain('\u202E');
    expect(issue?.summary.length).toBe(200);
    expect(issue?.status.startsWith('Done')).toBe(true);
    expect(issue?.status.length).toBe(200);
  });
  it('network error -> UPSTREAM; garbage body -> empty', async () => {
    mock().setJiraHandler(() => Promise.reject(new Error('net')));
    expect(await fetchIssueSummaries(['PROJ-41'])).toMatchObject({
      success: false,
      error: { code: 'UPSTREAM' },
    });
    mock().setJiraHandler(() => new Response('not json', { status: 200 }));
    expect(await fetchIssueSummaries(['PROJ-41'])).toEqual(ok([]));
    mock().setJiraHandler(
      () =>
        new Response(JSON.stringify({ issues: [null, { key: 'bad' }, { key: 'PROJ-41' }] }), {
          status: 200,
        }),
    );
    expect(await fetchIssueSummaries(['PROJ-41'])).toEqual(
      ok([{ key: 'PROJ-41', summary: '', status: '' }]),
    );
  });
});
