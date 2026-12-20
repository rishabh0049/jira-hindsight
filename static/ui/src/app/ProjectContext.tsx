import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import type { BootstrapDTO, Mode } from '@shared/defs';

export interface ProjectContextValue {
  projectKey: string;
  /** `live` reads synced data; `sample` reads generated sample data (never mixed; always bannered). */
  mode: Mode;
  setMode: (mode: Mode) => void;
  perms: BootstrapDTO['perms'];
  bootstrap: BootstrapDTO;
  /**
   * Re-fetches `getBootstrap` (settings / manifest / run). Resolves when done. Feature tabs should include
   * `bootstrap.manifest?.seq` in their `useAsync` deps so they refetch after a sync publishes a new snapshot.
   */
  refreshBootstrap: () => Promise<void>;
}

const ProjectContext = createContext<ProjectContextValue | null>(null);

export function ProjectProvider({
  value,
  children,
}: {
  value: ProjectContextValue;
  children: ReactNode;
}) {
  return <ProjectContext.Provider value={value}>{children}</ProjectContext.Provider>;
}

/** Throws when used outside `ProjectProvider` (a programmer error, caught by the nearest ErrorBoundary). */
export function useProjectContext(): ProjectContextValue {
  const value = useContext(ProjectContext);
  if (value === null) throw new Error('useProjectContext must be used inside <ProjectProvider>');
  return value;
}
