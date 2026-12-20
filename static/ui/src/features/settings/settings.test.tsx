import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { appError, fail, ok } from '@shared/result';
import { expectNoA11yViolationsInBothModes } from '../../../tests/a11y';
import { mock, renderProject } from '../overview/testkit';
import type { ProjectOptions } from '../overview/testkit';

async function openSettings(opts: ProjectOptions = {}) {
  const user = userEvent.setup();
  const view = await renderProject(opts);
  await user.click(screen.getByRole('tab', { name: /Settings/ }));
  await screen.findByRole('heading', { level: 2, name: 'Settings' });
  return { user, ...view };
}

const field = (name: string): HTMLInputElement => screen.getByRole('spinbutton', { name });
const saveCalls = () => mock().calls.filter((c) => c.name === 'saveSettings');

async function setNumber(user: ReturnType<typeof userEvent.setup>, name: string, value: string) {
  const input = field(name);
  await user.clear(input);
  await user.type(input, value);
}

describe('Settings: admin', () => {
  it('shows the saved values in editable controls', async () => {
    await openSettings();
    expect(field('Observation window')).toHaveValue(72);
    expect(field('Loss threshold')).toHaveValue(25);
    expect(field('Lookback')).toHaveValue(90);
    expect(
      screen.getByRole('switch', { name: /Open on sample data by default/ }),
    ).not.toBeChecked();
    expect(screen.getByText('Story')).toBeInTheDocument();
    expect(screen.getByText('5b10ac8d82e05b22cc7d4ef5')).toBeInTheDocument();
    expect(screen.getByText('handoff note')).toBeInTheDocument();
    expect(screen.getByText(/Agents only — never enter people/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    expect(screen.queryByText(/Only project admins can change them/)).toBeNull();
  });

  it('stage mapping: unmapped flagged, overridden marked, long names truncated with a title (EC-85)', async () => {
    const user = userEvent.setup();
    await openSettings();
    const table = screen.getByRole('table', { name: /Jira statuses and the stage/ });
    expect(within(table).getAllByText('Unmapped: placed by category')).toHaveLength(2);
    const shipped = within(table).getByText('Shipped').closest('tr')!;
    expect(within(shipped).getByText('Overridden')).toBeInTheDocument();
    expect(within(shipped).getByRole('combobox')).toHaveValue('release');
    const long = within(table).getByTitle(/Blocked by an extremely long upstream/);
    expect(long.className).toMatch(/truncate/);
    // mapping a status resolves its "unmapped" flag and marks it overridden
    const select = screen.getByRole('combobox', { name: 'Stage for Awaiting Customer' });
    await user.selectOptions(select, 'review');
    const row = within(table).getByText('Awaiting Customer').closest('tr')!;
    expect(within(row).getByText('Overridden')).toBeInTheDocument();
    expect(within(table).getAllByText('Unmapped: placed by category')).toHaveLength(1);
    expect(screen.getByText('You have unsaved changes')).toBeInTheDocument();
    // reset to defaults clears every override
    await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(within(table).queryByText('Overridden')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset to defaults' })).toBeDisabled();
  });

  it('saves with expectedVersion and the validated input, then shows a confirmation', async () => {
    const user = userEvent.setup();
    await openSettings();
    await setNumber(user, 'Observation window', '48');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Stage for Awaiting Customer' }),
      'review',
    );
    await user.click(screen.getByRole('switch', { name: /Open on sample data by default/ }));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect((await screen.findAllByText(/Settings saved\. Sync again/)).length).toBeGreaterThan(0);
    expect(saveCalls()).toHaveLength(1);
    expect(saveCalls()[0]?.arg).toMatchObject({
      projectKey: 'PROJ',
      expectedVersion: 7,
      settings: {
        windowHours: 48,
        lossThreshold: 25,
        sampleMode: true,
        statusOverrides: { '10009': 'release', '10042': 'review' },
      },
    });
    // the saved version is adopted (form remounts from the refreshed bootstrap): clean again
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    });
    expect(field('Observation window')).toHaveValue(48);
    expect(mock().calls.some((c) => c.name === 'getOverview')).toBe(true);
  });

  it('client validation uses the server schema: errors are announced, focused and nothing is sent', async () => {
    const user = userEvent.setup();
    await openSettings();
    await setNumber(user, 'Observation window', '999');
    await setNumber(user, 'Lookback', '5');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    const summary = await screen.findByRole('alert');
    expect(within(summary).getByText('Settings not saved')).toBeInTheDocument();
    expect(within(summary).getByRole('button', { name: 'Observation window' })).toBeInTheDocument();
    expect(within(summary).getByRole('button', { name: 'Lookback' })).toBeInTheDocument();
    expect(saveCalls()).toHaveLength(0);
    const win = field('Observation window');
    expect(win).toHaveAttribute('aria-invalid', 'true');
    expect(win).toHaveFocus();
    expect(win).toHaveAccessibleDescription(/Enter a whole number from 1 to 336/);
    // the summary links move focus to the field
    await user.click(within(summary).getByRole('button', { name: 'Lookback' }));
    expect(field('Lookback')).toHaveFocus();
    // fixing the value clears the error
    await setNumber(user, 'Observation window', '48');
    await setNumber(user, 'Lookback', '30');
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull();
    });
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect((await screen.findAllByText(/Settings saved/)).length).toBeGreaterThan(0);
  });

  it('an empty number field is invalid', async () => {
    const user = userEvent.setup();
    await openSettings();
    await user.clear(field('Loss threshold'));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(await screen.findByText('Settings not saved')).toBeInTheDocument();
    expect(saveCalls()).toHaveLength(0);
  });

  it('CONFLICT shows a banner with Reload settings, never overwrites, and reload discards the draft', async () => {
    const user = userEvent.setup();
    await openSettings({ state: 'conflict' });
    await setNumber(user, 'Observation window', '24');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect((await screen.findAllByText('Settings changed elsewhere')).length).toBeGreaterThan(0);
    expect(saveCalls()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save settings' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Reload settings' }));
    await waitFor(() => {
      expect(screen.queryByText('Settings changed elsewhere')).toBeNull();
    });
    expect(field('Observation window')).toHaveValue(72);
    expect(saveCalls()).toHaveLength(1);
  });

  it('server-side VALIDATION is mapped back onto the field', async () => {
    const user = userEvent.setup();
    mock().setHandler('saveSettings', () =>
      fail(appError('VALIDATION', 'bad', { details: { fieldErrors: { windowHours: ['nope'] } } })),
    );
    await openSettings();
    await setNumber(user, 'Observation window', '48');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/The server did not accept this value/)).toBeInTheDocument();
    expect(field('Observation window')).toHaveAttribute('aria-invalid', 'true');
    expect(field('Observation window')).toHaveFocus();
    // editing the field clears the server error
    await setNumber(user, 'Observation window', '49');
    expect(field('Observation window')).not.toHaveAttribute('aria-invalid');
  });

  it('other save failures are reported without losing the draft', async () => {
    const user = userEvent.setup();
    mock().fail('saveSettings', 'UPSTREAM');
    await openSettings();
    await setNumber(user, 'Observation window', '48');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect((await screen.findAllByText(/Settings could not be saved/)).length).toBeGreaterThan(0);
    expect(field('Observation window')).toHaveValue(48);
    // a VALIDATION error without field details still reports failure
    mock().setHandler('saveSettings', () => fail(appError('VALIDATION', 'bad')));
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    expect((await screen.findAllByText(/Settings could not be saved/)).length).toBeGreaterThan(0);
  });

  it('tag lists: validate, de-duplicate, add, remove; agents-only helper text', async () => {
    const user = userEvent.setup();
    await openSettings();
    const add = screen.getByRole('textbox', { name: 'Add an agent account ID' });
    await user.type(add, 'no!{Enter}');
    expect(screen.getByText(/Enter a valid account ID/)).toBeInTheDocument();
    await user.clear(add);
    await user.type(add, '5b10ac8d82e05b22cc7d4ef5{Enter}');
    expect(screen.getByText(/is already in the list/)).toBeInTheDocument();
    await user.clear(add);
    await user.type(add, 'agent-account-2');
    await user.click(screen.getAllByRole('button', { name: 'Add' })[1]!);
    expect(screen.getByText('agent-account-2')).toBeInTheDocument();
    expect(screen.getByText('2 of 20 added')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove agent-account-2' }));
    expect(screen.queryByText('agent-account-2')).toBeNull();
    expect(add).toHaveFocus();
    // issue types + lexicon
    await user.type(screen.getByRole('textbox', { name: 'Add an issue type' }), 'Epic{Enter}');
    expect(screen.getByText('Epic')).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Add a phrase' }), 'x{Enter}');
    expect(screen.getByText(/Use 2–40 letters/)).toBeInTheDocument();
    // empty input is a no-op
    await user.clear(screen.getByRole('textbox', { name: 'Add a phrase' }));
    await user.type(screen.getByRole('textbox', { name: 'Add a phrase' }), '   {Enter}');
    await user.click(screen.getByRole('button', { name: 'Remove Epic' }));
    await user.click(screen.getByRole('button', { name: 'Remove Story' }));
    await user.click(screen.getByRole('button', { name: 'Remove Task' }));
    await user.click(screen.getByRole('button', { name: 'Remove Bug' }));
    await user.click(screen.getByRole('button', { name: 'Remove Improvement' }));
    expect(screen.getAllByText('None added.').length).toBeGreaterThan(0);
  });

  it('tag lists stop at their maximum', async () => {
    const user = userEvent.setup();
    mock().setHandler('getBootstrap', async (arg) => {
      const { bootstrapFixture, settingsFixture } = await import('../../../tests/mocks/fixtures');
      return ok(
        bootstrapFixture(arg.projectKey, {
          settings: settingsFixture({
            agentAccountIds: Array.from({ length: 20 }, (_, i) => `agent-${1000 + i}`),
          }),
        }),
      );
    });
    await openSettings();
    await user.type(
      screen.getByRole('textbox', { name: 'Add an agent account ID' }),
      'agent-9999{Enter}',
    );
    expect(screen.getByText('You can add at most 20.')).toBeInTheDocument();
  });

  it('keeps unsaved edits when switching tabs, marks the tab, and can discard', async () => {
    const user = userEvent.setup();
    await openSettings();
    await setNumber(user, 'Lookback', '120');
    expect(screen.getByRole('tab', { name: /Settings.*unsaved changes/ })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    await screen.findByRole('heading', { name: 'Flow map' });
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    expect(await screen.findByText('You have unsaved changes')).toBeInTheDocument();
    expect(field('Lookback')).toHaveValue(120);
    await user.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(field('Lookback')).toHaveValue(90);
    expect(screen.queryByText('You have unsaved changes')).toBeNull();
    expect(screen.queryByRole('tab', { name: /unsaved changes/ })).toBeNull();
  });

  it('warns on page unload only while there are unsaved changes', async () => {
    const user = userEvent.setup();
    await openSettings();
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    await setNumber(user, 'Lookback', '100');
    const dirty = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it('a draft made against an older version is not silently applied (conflict banner)', async () => {
    const user = userEvent.setup();
    await openSettings();
    await setNumber(user, 'Lookback', '100');
    await user.click(screen.getByRole('tab', { name: /Settings/ }));
    mock().setHandler('getBootstrap', async (arg) => {
      const { bootstrapFixture, settingsFixture } = await import('../../../tests/mocks/fixtures');
      return ok(
        bootstrapFixture(arg.projectKey, {
          settings: settingsFixture({ version: 8, lookbackDays: 45 }),
        }),
      );
    });
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    // force a bootstrap refresh by starting a sync (admin header button)
    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => {
      expect(mock().calls.filter((c) => c.name === 'getBootstrap').length).toBeGreaterThan(1);
    });
    await user.click(await screen.findByRole('tab', { name: /Settings/ }));
    expect(await screen.findByText('Settings changed elsewhere')).toBeInTheDocument();
    expect(field('Lookback')).toHaveValue(45);
  });
});

describe('Settings: not enabled', () => {
  it('admins can enable the project from Settings', async () => {
    const { user } = await openSettings({ state: 'notEnabled' });
    expect(screen.getByText('Hindsight is not enabled for this project yet.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Enable project' }));
    await waitFor(() => {
      expect(screen.getByText('Hindsight is enabled for this project.')).toBeInTheDocument();
    });
  });

  it('enable failures are reported', async () => {
    mock().fail('enableProject', 'FORBIDDEN');
    const { user } = await openSettings({ state: 'notEnabled' });
    await user.click(screen.getByRole('button', { name: 'Enable project' }));
    expect((await screen.findAllByText(/Could not enable the project/)).length).toBeGreaterThan(0);
  });
});

describe('Settings: non-admin', () => {
  it('is read-only: every control disabled, no save bar, no danger zone', async () => {
    await openSettings({ perms: 'member' });
    expect(screen.getByText(/Only project admins can change them/)).toBeInTheDocument();
    for (const spin of screen.getAllByRole('spinbutton')) expect(spin).toBeDisabled();
    expect(screen.getByRole('switch', { name: /Open on sample data by default/ })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Stage for Awaiting Customer' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save settings' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset to defaults' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Remove / })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Danger zone' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Enable project' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Agent accounts' })).toBeNull();
    expect(screen.queryByText('5b10ac8d82e05b22cc7d4ef5')).toBeNull();
  });

  it('not-enabled copy for members', async () => {
    await openSettings({ perms: 'member', state: 'notEnabled' });
    expect(screen.getByText(/A project admin needs to enable it/)).toBeInTheDocument();
  });
});

describe('Operations panel', () => {
  it('lists the runs with status, start, duration, coverage, points, errors, and the storage estimate', async () => {
    await openSettings();
    const table = await screen.findByRole('table', { name: 'Recent sync runs' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent('completed');
    expect(rows[0]).toHaveTextContent('3 min 34 s');
    expect(rows[0]).toHaveTextContent('97%');
    expect(rows[0]).toHaveTextContent('5,210');
    expect(rows[1]).toHaveTextContent('completed with errors');
    expect(rows[1]).toHaveTextContent('Incremental');
    expect(rows[2]).toHaveTextContent('paused by Jira rate limits');
    expect(screen.getByText('Estimated storage use: 1.5 MB')).toBeInTheDocument();
  });

  it('shows a loading skeleton, empty history, storage unknown, forbidden and errors', async () => {
    mock().setHandler('getRunHistory', () => new Promise(() => undefined));
    const a = await openSettings();
    expect(await screen.findByText('Loading sync history…')).toBeInTheDocument();
    a.unmount();

    mock().setHandler('getRunHistory', () => ok([]));
    mock().setHandler('getBootstrap', async (arg) => {
      const { bootstrapFixture, settingsFixture } = await import('../../../tests/mocks/fixtures');
      return ok(
        bootstrapFixture(arg.projectKey, {
          settings: settingsFixture({ estimatedStorageBytes: null }),
        }),
      );
    });
    const b = await openSettings();
    expect(await screen.findByText('No syncs have run yet.')).toBeInTheDocument();
    expect(screen.getByText('Estimated storage use: not available')).toBeInTheDocument();
    b.unmount();

    mock().fail('getRunHistory', 'FORBIDDEN');
    const c = await openSettings();
    expect(
      await screen.findByText(/Only project admins can see sync operations/),
    ).toBeInTheDocument();
    c.unmount();

    mock().fail('getRunHistory', { code: 'UPSTREAM', retryable: false });
    const d = await openSettings();
    const alert = await screen.findAllByRole('alert');
    expect(alert.length).toBeGreaterThan(0);
    mock().clearFaults();
    await d.user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('table', { name: 'Recent sync runs' })).toBeInTheDocument();
  });
});

describe('Danger zone', () => {
  it('purge requires typing DELETE exactly, then reports the result', async () => {
    const { user } = await openSettings();
    await user.click(screen.getByRole('button', { name: 'Delete all Hindsight data…' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: /Delete all Hindsight data for PROJ/,
    });
    const confirm = within(dialog).getByRole('button', { name: 'Delete data' });
    const input = within(dialog).getByRole('textbox', { name: /Type DELETE to confirm/ });
    expect(input).toHaveFocus();
    expect(confirm).toBeDisabled();
    await user.type(input, 'delete');
    expect(confirm).toBeDisabled();
    await user.clear(input);
    await user.type(input, 'DELETE');
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    expect(
      (await screen.findAllByText('Deleted 1,234 stored records for this project.')).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(mock().calls.find((c) => c.name === 'purgeData')?.arg).toEqual({
      projectKey: 'PROJ',
      confirm: 'DELETE',
    });
  });

  it('a failed purge keeps the dialog open with the error; cancel and Esc close it', async () => {
    mock().fail('purgeData', 'FORBIDDEN');
    const { user } = await openSettings();
    await user.click(screen.getByRole('button', { name: 'Delete all Hindsight data…' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByRole('textbox'), 'DELETE');
    await user.click(within(dialog).getByRole('button', { name: 'Delete data' }));
    expect(await within(dialog).findByText(/Could not delete the data/)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Delete all Hindsight data…' }));
    await screen.findByRole('alertdialog');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete all Hindsight data…' })).toHaveFocus();
  });
});

describe('Settings a11y and layout', () => {
  it('has no axe violations in light and dark (editable, read-only, with errors)', async () => {
    const user = userEvent.setup();
    const a = await openSettings();
    await expectNoA11yViolationsInBothModes(a.container);
    await setNumber(user, 'Observation window', '999');
    await user.click(screen.getByRole('button', { name: 'Save settings' }));
    await screen.findByText('Settings not saved');
    await expectNoA11yViolationsInBothModes(a.container);
    a.unmount();
    const b = await openSettings({ perms: 'member' });
    await expectNoA11yViolationsInBothModes(b.container);
  });

  it('danger dialog has no axe violations', async () => {
    const { user } = await openSettings();
    await user.click(screen.getByRole('button', { name: 'Delete all Hindsight data…' }));
    const dialog = await screen.findByRole('alertdialog');
    await expectNoA11yViolationsInBothModes(dialog);
  });

  it('typing into a number field via change events also works (fireEvent)', async () => {
    await openSettings();
    fireEvent.change(field('Lookback'), { target: { value: '200' } });
    expect(await screen.findByText('You have unsaved changes')).toBeInTheDocument();
  });
});
