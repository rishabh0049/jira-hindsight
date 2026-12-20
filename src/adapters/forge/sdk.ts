/**
 * Default wiring: binds the real Forge SDKs to the structural seams the adapters accept.
 * This is the ONLY place (besides handlers) that imports `@forge/*` for adapters; unit tests never import it
 * for behaviour — they inject fakes into `createForgeAdapters({ sdk })`.
 */
import { asApp, asUser, route } from '@forge/api';
import { Queue } from '@forge/events';
import { kvs } from '@forge/kvs';
import type { JiraSdk } from './jiraClient';
import type { KvsClient } from './kvsStorage';
import type { QueueConstructor } from './queue';

export interface ForgeSdkBundle {
  jira: JiraSdk;
  kvs: KvsClient;
  Queue: QueueConstructor;
}

export function createDefaultSdk(): ForgeSdkBundle {
  return {
    jira: {
      route,
      asApp: () => asApp(),
      asUser: () => asUser(),
    },
    kvs: {
      get: <T>(key: string) => kvs.get<T>(key),
      set: (key, value, options) =>
        options === undefined ? kvs.set(key, value) : kvs.set(key, value, options),
      delete: (key) => kvs.delete(key),
      transact: () => kvs.transact(),
    },
    Queue,
  };
}
