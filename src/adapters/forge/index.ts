import type { ClockPort, JiraPort, LoggerPort, QueuePort, StoragePort } from '../../app/ports';
import { createSystemClock } from './clock';
import { createJiraClient } from './jiraClient';
import { createKvsStorage } from './kvsStorage';
import { createEnvLogger } from './logger';
import { createForgeQueue, SYNC_QUEUE_KEY } from './queue';
import { createDefaultSdk } from './sdk';
import type { ForgeSdkBundle } from './sdk';

export { createSystemClock } from './clock';
export { createJiraClient } from './jiraClient';
export type { JiraClientDeps, JiraSdk } from './jiraClient';
export { createKvsStorage } from './kvsStorage';
export type { KvsClient, KvsStorageDeps } from './kvsStorage';
export { createEnvLogger, createJsonLogger, parseLogLevel } from './logger';
export { createForgeQueue, SYNC_QUEUE_KEY } from './queue';
export type { ForgeQueueDeps, QueueClient, QueueConstructor } from './queue';
export { createDefaultSdk } from './sdk';
export type { ForgeSdkBundle } from './sdk';
export { POINT_COSTS } from './jiraPoints';

export interface ForgeAdapters {
  clock: ClockPort;
  logger: LoggerPort;
  storage: StoragePort;
  queue: QueuePort;
  jira: JiraPort;
}

export interface CreateForgeAdaptersOptions {
  /** Injected SDKs (tests). Defaults to the real `@forge/*` bindings. */
  sdk?: ForgeSdkBundle;
  /** Environment for `LOG_LEVEL`; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  logger?: LoggerPort;
  clock?: ClockPort;
  queueKey?: string;
}

/** Composition root for everything that touches the Forge platform. Cheap to call once per invocation. */
export function createForgeAdapters(options: CreateForgeAdaptersOptions = {}): ForgeAdapters {
  const sdk = options.sdk ?? createDefaultSdk();
  const logger = options.logger ?? createEnvLogger(options.env ?? process.env);
  const clock = options.clock ?? createSystemClock();
  return {
    clock,
    logger,
    storage: createKvsStorage({ kvs: sdk.kvs, logger }),
    queue: createForgeQueue({ Queue: sdk.Queue, key: options.queueKey ?? SYNC_QUEUE_KEY, logger }),
    jira: createJiraClient({ sdk: sdk.jira, logger, now: () => clock.now() }),
  };
}
