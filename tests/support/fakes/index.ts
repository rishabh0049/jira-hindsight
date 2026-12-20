/**
 * High-fidelity test doubles for Hindsight (Forge has no emulator). Import everything from here:
 *   import { FakeClock, InMemoryStorage, InMemoryQueue, FakeJira, JiraWorld } from '@tests/support/fakes';
 */
export { FakeClock, DEFAULT_NOW } from './fakeClock';
export type { FakeClockOptions, SleepRecord } from './fakeClock';

export { FakeCrypto, realCompressor } from './fakeCrypto';
export type { FakeCryptoOptions } from './fakeCrypto';

export {
  CapturingLogger,
  assertNoPii,
  assertLogShape,
  findPii,
  logShapeViolations,
} from './capturingLogger';
export type { LogEntry, LogLevel } from './capturingLogger';

export {
  InMemoryStorage,
  KVS_KEY_PATTERN,
  KVS_MAX_DEPTH,
  KVS_MAX_TRANSACT_BYTES,
  KVS_RATE_UNIT_BYTES,
  KVS_RATE_WINDOW_MS,
} from './inMemoryStorage';
export type {
  FaultHandle,
  FaultOptions,
  InMemoryStorageOptions,
  StorageCallInfo,
  StorageCallRecord,
  StorageLimits,
  StorageOp,
  StorageSnapshot,
} from './inMemoryStorage';

export {
  InMemoryQueue,
  QUEUE_MAX_APP_RETRIES,
  QUEUE_MAX_EVENT_BYTES_LONG_RUNNING,
  QUEUE_MAX_RETRY_DATA_BYTES,
} from './inMemoryQueue';
export type {
  Consumer,
  ConsumerFn,
  DeadLetter,
  DeliveryMeta,
  DeliveryOutcome,
  DeliveryRecord,
  DrainOptions,
  DrainReport,
  DropOptions,
  DuplicateSpec,
  InMemoryQueueOptions,
  LostEvent,
  PendingEvent,
  PushRequestRecord,
  PushedEvent,
} from './inMemoryQueue';

export { FakeJira, JIRA_METHODS } from './fakeJira';
export type {
  FakeJiraOptions,
  ForbidOptions,
  InjectionHandle,
  JiraCallContext,
  JiraCallRecord,
  JiraMethod,
  RateLimitReason,
  RateLimitSpec,
} from './fakeJira';

export { parseJql } from './jql';
export type { JqlParse, ParsedJql } from './jql';

export { adf, adfToText, questionText, statementText } from './adf';
export type { AdfDoc, AdfNode } from './adf';
export { formatIsoZ, formatJiraTime, parseJiraTime } from './jiraTime';
export { Rng, mulberry32 } from './prng';

export { JiraWorld, FIELD_IDS, RESOLUTIONS, STATUS_IDS } from '../jiraWorld';
export type {
  AccountType,
  Actor,
  CommentInput,
  CreateIssueInput,
  JiraWorldOptions,
  PermissionGrant,
  People,
  RawHistoryInput,
  WorldComment,
  WorldHistory,
  WorldIssue,
  WorldJson,
  WorldProject,
  WorldStatus,
} from '../jiraWorld';
export type { GenerateOptions, GenerateRates, GenerateSummary } from './jiraGenerator';
