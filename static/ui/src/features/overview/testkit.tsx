/** Shared helpers for the project-page feature tests (Overview, flow map, edge drawer, settings). */
import { render, screen } from '@testing-library/react';
import type { RenderResult } from '@testing-library/react';
import ProjectApp from '@ui/app/ProjectApp';
import { ensureHindsightMock } from '../../../tests/mocks/bridge';
import type { MockState } from '../../../tests/mocks/bridge';
import { bootstrapFixture } from '../../../tests/mocks/fixtures';
import type { BootstrapOptions } from '../../../tests/mocks/fixtures';
import { clearStoredDraft } from '../settings/draftStore';

export const mock = () => ensureHindsightMock();

export interface ProjectOptions {
  state?: MockState;
  perms?: 'admin' | 'member';
  boot?: BootstrapOptions;
  sample?: boolean;
}

/** Renders the real project shell against the mock bridge and waits for the header. */
export async function renderProject(opts: ProjectOptions = {}): Promise<RenderResult> {
  clearStoredDraft();
  const m = mock();
  if (opts.state) m.setState(opts.state);
  if (opts.perms) m.setPerms(opts.perms);
  if (opts.boot) {
    const base = opts.boot;
    m.setHandler('getBootstrap', (arg) => ({
      success: true as const,
      data: bootstrapFixture(arg.projectKey, base),
    }));
  }
  const result = render(<ProjectApp projectKey="PROJ" />);
  await screen.findByRole('heading', { level: 1 });
  return result;
}
