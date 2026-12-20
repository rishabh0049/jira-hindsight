import { useSyncExternalStore } from 'react';
import type { Draft } from './draft';

/**
 * Unsaved settings edits, kept per project so switching tabs never loses them. Deliberately free of the zod
 * schema (which lives in `draft.ts` and the lazy Settings chunk): the shell only needs `useSettingsDirty`.
 */
interface StoredDraft {
  baseVersion: number;
  draft: Draft;
}

const drafts = new Map<string, StoredDraft>();
const listeners = new Set<() => void>();
let revision = 0;

function emit(): void {
  revision++;
  for (const l of listeners) l();
}

export function getStoredDraft(projectKey: string): StoredDraft | undefined {
  return drafts.get(projectKey);
}

export function storeDraft(projectKey: string, value: StoredDraft): void {
  drafts.set(projectKey, value);
  emit();
}

export function clearStoredDraft(projectKey?: string): void {
  if (projectKey === undefined) drafts.clear();
  else drafts.delete(projectKey);
  emit();
}

/** True while the project has unsaved settings edits (drives the "unsaved" marker on the tab). */
export function useSettingsDirty(projectKey: string): boolean {
  useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    () => revision,
    () => revision,
  );
  return drafts.has(projectKey);
}
