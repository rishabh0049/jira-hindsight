import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { appError, fail } from '@shared/result';
import { ensureHindsightMock } from '../../tests/mocks/bridge';
import { expectNoA11yViolationsInBothModes } from '../../tests/a11y';
import { parseContext, resetForgeContextCache } from '../lib/forgeContext';
import { ErrorBoundary } from './ErrorBoundary';
import { Root, resolveSurface } from './Root';
import { useProjectContext } from './ProjectContext';
import { isRunActive } from './ProjectApp';

const mock = () => ensureHindsightMock();

describe('resolveSurface', () => {
  const project = parseContext({
    extension: { type: 'jira:projectPage', project: { key: 'PROJ' } },
  });
  const guard = parseContext({
    extension: { type: 'jira:issuePanel', issue: { key: 'PROJ-9' }, project: { key: 'PROJ' } },
  });
  it('follows the module type', () => {
    expect(resolveSurface(project, '')).toEqual({ kind: 'project', projectKey: 'PROJ' });
    expect(resolveSurface(guard, '')).toEqual({
      kind: 'guard',
      issueKey: 'PROJ-9',
      projectKey: 'PROJ',
    });
  });
  it('?surface overrides the type but keys always come from context', () => {
    expect(resolveSurface(guard, '?surface=project')).toEqual({
      kind: 'project',
      projectKey: 'PROJ',
    });
    expect(resolveSurface(project, '?surface=guard')).toEqual({ kind: 'unsupported' });
    expect(resolveSurface(project, '?surface=guard&issueKey=PROJ-1')).toEqual({
      kind: 'unsupported',
    });
    expect(resolveSurface(project, '?surface=evil')).toEqual({
      kind: 'project',
      projectKey: 'PROJ',
    });
  });
  it('unknown module types are unsupported', () => {
    expect(resolveSurface(parseContext({ extension: { type: 'jira:globalPage' } }), '')).toEqual({
      kind: 'unsupported',
    });
  });
});

describe('Root', () => {
  it('renders the project surface with tabs and sets <html lang>', async () => {
    mock().setContext({ locale: 'de-DE' });
    const { container } = render(<Root />);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Hindsight for PROJ' }),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Overview',
      'Handoffs',
      'Replay',
      'Trends',
      'Settings',
    ]);
    expect(document.documentElement.lang).toBe('de-DE');
    await expectNoA11yViolationsInBothModes(container);
  });
  it('renders the guard surface for the issue', async () => {
    mock().setContext({ surface: 'guard', issueKey: 'PROJ-12' });
    render(<Root />);
    expect(await screen.findByRole('heading', { name: /Handoff check/ })).toBeInTheDocument();
  });
  it('shows an actionable error when the context cannot be read, then recovers on retry', async () => {
    mock().setContext({ failContext: true });
    render(<Root />);
    expect(await screen.findByText('Couldn’t read the Jira context')).toBeInTheDocument();
    mock().setContext({ failContext: false });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
  });
  it('issue panel: when Jira reports a change it re-reads the context and shows the new issue (no reload)', async () => {
    mock().setContext({ surface: 'guard', issueKey: 'PROJ-1' });
    render(<Root />);
    expect(await screen.findByText('High risk')).toBeInTheDocument();
    mock().setContext({ surface: 'guard', issueKey: 'PROJ-2' });
    mock().emitEvent('JIRA_ISSUE_CHANGED');
    expect(await screen.findByText('Medium risk')).toBeInTheDocument();
    expect(
      mock()
        .calls.filter((c) => c.name === 'getGuardBrief')
        .map((c) => c.arg),
    ).toEqual([{ issueKey: 'PROJ-1' }, { issueKey: 'PROJ-2' }]);
  });

  it('only the issue panel listens for issue changes (Root re-reads the context, the panel re-reads the brief)', async () => {
    const project = render(<Root />);
    await screen.findByRole('heading', { level: 1, name: 'Hindsight for PROJ' });
    expect(mock().eventSubscribers('JIRA_ISSUE_CHANGED')).toBe(0);
    project.unmount();
    resetForgeContextCache();
    mock().setContext({ surface: 'guard', issueKey: 'PROJ-1' });
    const guard = render(<Root />);
    await screen.findByText('High risk');
    expect(mock().eventSubscribers('JIRA_ISSUE_CHANGED')).toBe(2);
    guard.unmount();
    expect(mock().eventSubscribers('JIRA_ISSUE_CHANGED')).toBe(0);
  });

  it('unsupported module type shows guidance', async () => {
    mock().setContext({ moduleType: 'jira:globalPage' });
    render(<Root />);
    expect(await screen.findByText('Open Hindsight from Jira')).toBeInTheDocument();
  });
});

describe('ProjectApp', () => {
  it('switches tabs, lazy-loads Replay/Trends with the right props', async () => {
    render(<Root />);
    await screen.findByRole('heading', { level: 1 });
    await userEvent.click(screen.getByRole('tab', { name: 'Replay' }));
    expect(await screen.findByRole('heading', { name: 'Replay' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Trends' }));
    expect(await screen.findByRole('heading', { name: 'Trends' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Settings' })).toBeInTheDocument();
  });
  it('shows a skeleton then the header snapshot chip (Live · synced)', async () => {
    mock().setLatency(5);
    render(<Root />);
    expect(await screen.findByText(/Live · synced/)).toBeInTheDocument();
  });
  it('sample toggle shows the persistent sample banner and passes mode=sample to tabs', async () => {
    render(<Root />);
    await screen.findByRole('heading', { level: 1 });
    await userEvent.click(screen.getByRole('switch', { name: /Show sample data/ }));
    expect(screen.getByText('Sample data', { selector: 'p' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Replay' }));
    expect(await screen.findByRole('heading', { name: 'Replay' })).toBeInTheDocument();
    expect(screen.getByText('Sample data', { selector: 'p' })).toBeInTheDocument();
  });
  it('stale / not synced / rate-limited states are visible', async () => {
    mock().setState('stale');
    const a = render(<Root />);
    expect(await screen.findByText(/Stale · synced/)).toBeInTheDocument();
    a.unmount();
    mock().setState('notSynced');
    const b = render(<Root />);
    expect(await screen.findByText('Not synced yet')).toBeInTheDocument();
    b.unmount();
    mock().setState('ratelimited');
    render(<Root />);
    expect(await screen.findByText('Sync paused by Jira rate limits')).toBeInTheDocument();
  });
  it('admin can start a sync; non-admin sees view only', async () => {
    const a = render(<Root />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }));
    await waitFor(() => {
      expect(mock().calls.some((c) => c.name === 'startSync')).toBe(true);
    });
    expect(
      await screen.findByText('Sync started. This can take a few minutes.'),
    ).toBeInTheDocument();
    a.unmount();
    mock().reset();
    mock().setPerms('member');
    render(<Root />);
    expect(await screen.findByText(/View only/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  });
  it('startSync failures are surfaced and announced; ALREADY_RUNNING is benign', async () => {
    mock().fail('startSync', 'UPSTREAM');
    render(<Root />);
    await userEvent.click(await screen.findByRole('button', { name: 'Sync now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t reach');
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    mock().fail('startSync', 'ALREADY_RUNNING');
    await userEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByText(/sync is already running/)).toBeInTheDocument();
  });
  it('bootstrap errors offer retry; no Browse permission shows no-access', async () => {
    mock().fail('getBootstrap', 'UPSTREAM');
    const a = render(<Root />);
    expect(await screen.findByRole('alert', {}, { timeout: 4000 })).toBeInTheDocument();
    mock().clearFaults();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    a.unmount();
    mock().setHandler('getBootstrap', () => {
      const r = { perms: { browse: false, admin: false } };
      return {
        success: true,
        data: {
          projectKey: 'PROJ',
          ...r,
          settings: {},
          manifest: null,
          run: null,
          rovo: { available: false },
        },
      } as never;
    });
    render(<Root />);
    expect(
      await screen.findByText('You don’t have access to this project’s data'),
    ).toBeInTheDocument();
  });
  it('UNAUTHORIZED offers a page reload', async () => {
    mock().fail('getBootstrap', 'UNAUTHORIZED');
    const reload = vi.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { reload, search: '' },
    });
    render(<Root />);
    await userEvent.click(await screen.findByRole('button', { name: 'Reload page' }));
    expect(reload).toHaveBeenCalled();
  });
  it('isRunActive', () => {
    expect(isRunActive(null)).toBe(false);
    expect(isRunActive(undefined)).toBe(false);
  });
  it('useProjectContext outside a provider throws', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    function Bad() {
      useProjectContext();
      return null;
    }
    expect(() => render(<Bad />)).toThrow(/ProjectProvider/);
    spy.mockRestore();
  });
});

describe('ErrorBoundary', () => {
  it('contains a crash, logs without user data, and recovers on retry', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let boom = true;
    function Crashy() {
      if (boom) throw new Error('secret ticket text');
      return <p>fine</p>;
    }
    const { container } = render(
      <ErrorBoundary area="test">
        <Crashy />
      </ErrorBoundary>,
    );
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('This section crashed')).toBeInTheDocument();
    expect(JSON.stringify(spy.mock.calls)).not.toContain('secret ticket text');
    expect(
      spy.mock.calls.some((c) => String(c[0]).includes('[ErrorBoundary.componentDidCatch]')),
    ).toBe(true);
    await expectNoA11yViolationsInBothModes(container);
    boom = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('fine')).toBeInTheDocument();
    spy.mockRestore();
  });
  it('unused import guard', () => {
    expect(fail(appError('INTERNAL', 'x')).success).toBe(false);
  });
});
