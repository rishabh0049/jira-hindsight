import type { RunDTO, RunStatus } from '@shared/defs';

const ACTIVE: ReadonlySet<RunStatus> = new Set([
  'queued',
  'discovering',
  'processing',
  'finalizing',
  'paused_rate_limit',
]);

/** A run that has not reached a terminal status (includes the rate-limit pause). */
export function isRunActive(run: RunDTO | null | undefined): boolean {
  return run !== null && run !== undefined && ACTIVE.has(run.status);
}

export type RunStatusKey = `overview.run.status.${RunStatus}`;

export function runStatusKey(status: RunStatus): RunStatusKey {
  return `overview.run.status.${status}`;
}

export type TabId = 'overview' | 'handoffs' | 'replay' | 'trends' | 'settings';
