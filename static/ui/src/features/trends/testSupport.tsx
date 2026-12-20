import type { ReactElement } from 'react';
import { render } from '@testing-library/react';
import type { BootstrapDTO, Mode } from '@shared/defs';
import { ProjectProvider } from '../../app/ProjectContext';
import { bootstrapFixture } from '../../../tests/mocks/fixtures';

/** Renders `ui` inside a ProjectProvider (Trends / Replay read settings + snapshot seq from it). */
export function renderInProject(
  ui: ReactElement,
  opts: { mode?: Mode; bootstrap?: BootstrapDTO } = {},
) {
  const bootstrap = opts.bootstrap ?? bootstrapFixture('PROJ');
  return render(
    <ProjectProvider
      value={{
        projectKey: 'PROJ',
        mode: opts.mode ?? 'live',
        setMode: () => undefined,
        perms: bootstrap.perms,
        bootstrap,
        refreshBootstrap: () => Promise.resolve(),
      }}
    >
      {ui}
    </ProjectProvider>,
  );
}

/** Narrowing helper for tests (the lint rules forbid both `as` on nullable values and `!`). */
export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}
