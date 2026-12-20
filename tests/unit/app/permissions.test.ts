import { describe, expect, it } from 'vitest';
import { jiraFailureToAppError } from '@/app/errors';
import {
  loadPermissions,
  requireAdmin,
  requireBrowse,
  requirePrincipal,
} from '@/app/security/permissions';
import { assertNoPii } from '@tests/support/fakes';
import { createTestApp } from '@tests/support/harness';
import { JiraWorld } from '@tests/support/fakes';

describe('permission guards', () => {
  it('requirePrincipal: absent/blank => UNAUTHORIZED', () => {
    for (const bad of [undefined, null, '', '   ']) {
      const r = requirePrincipal(bad);
      expect(!r.success && r.error.code).toBe('UNAUTHORIZED');
    }
    const ok = requirePrincipal('acc-1');
    expect(ok.success && ok.data).toEqual({ accountId: 'acc-1' });
  });

  it('invalid project key => VALIDATION before any Jira call', async () => {
    const app = createTestApp({ world: new JiraWorld() });
    for (const k of ['pk', 'P', 'TOOLONGKEY1X', 'A B', '1AB', 'A";']) {
      const r = await requireBrowse(app.deps, k);
      expect(!r.success && r.error.code).toBe('VALIDATION');
    }
    expect(app.jira.calls.getMyPermissions).toBe(0);
  });

  it('browse / admin matrix: admin ok, member browse-only, outsider forbidden, anonymous forbidden', async () => {
    const world = new JiraWorld();
    const app = createTestApp({ world });
    const p = world.people;
    app.jira.setUser(p.alice);
    expect((await requireAdmin(app.deps, 'PK')).success).toBe(true);
    expect((await requireBrowse(app.deps, 'PK')).success).toBe(true);
    app.jira.setUser(p.bob);
    expect((await requireBrowse(app.deps, 'PK')).success).toBe(true);
    const notAdmin = await requireAdmin(app.deps, 'PK');
    expect(!notAdmin.success && notAdmin.error.code).toBe('FORBIDDEN');
    world.setPermissions(p.erin, { browse: [], admin: [] });
    app.jira.setUser(p.erin);
    const noBrowse = await requireBrowse(app.deps, 'PK');
    expect(!noBrowse.success && noBrowse.error.code).toBe('FORBIDDEN');
    const noAdmin = await requireAdmin(app.deps, 'PK');
    expect(!noAdmin.success && noAdmin.error.code).toBe('FORBIDDEN');
    app.jira.setUser(null);
    expect((await requireBrowse(app.deps, 'PK')).success).toBe(false);
  });

  it('every permission lookup runs asUser; unknown project is indistinguishable from forbidden-ish failures and logs no PII', async () => {
    const world = new JiraWorld();
    const app = createTestApp({ world });
    await requireBrowse(app.deps, 'PK');
    expect(app.jira.callLog.every((c) => c.as === 'user')).toBe(true);
    const r = await loadPermissions(app.deps, 'NOPE');
    expect(!r.success && r.error.code).toBe('FORBIDDEN');
    app.jira.failNext('getMyPermissions', { kind: 'TRANSIENT', message: 'down' });
    const t = await loadPermissions(app.deps, 'PK');
    expect(!t.success && [t.error.code, t.error.retryable]).toEqual(['UPSTREAM', true]);
    assertNoPii(app.logger.entries, world.piiStrings());
  });
});

describe('jiraFailureToAppError', () => {
  it('maps every kind without leaking upstream text', () => {
    const m = (kind: Parameters<typeof jiraFailureToAppError>[0]['kind'], extra = {}) =>
      jiraFailureToAppError({ kind, message: 'SECRET ticket text', ...extra });
    expect(m('RATE_LIMIT_QUOTA', { retryAfterSec: 9 })).toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
      details: { retryAfterSec: 9 },
    });
    expect(m('RATE_LIMIT_BURST')).toMatchObject({ code: 'RATE_LIMITED' });
    expect(m('TRANSIENT')).toMatchObject({ code: 'UPSTREAM', retryable: true });
    expect(m('PERMANENT_ITEM').code).toBe('FORBIDDEN');
    expect(m('PROJECT_INACCESSIBLE').code).toBe('FORBIDDEN');
    expect(m('CONTRACT')).toMatchObject({ code: 'UPSTREAM', retryable: false });
    for (const k of ['RATE_LIMIT_QUOTA', 'TRANSIENT', 'PERMANENT_ITEM', 'CONTRACT'] as const) {
      expect(JSON.stringify(m(k))).not.toContain('SECRET');
    }
  });
});
