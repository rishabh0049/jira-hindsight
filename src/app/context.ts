import type { ClockPort } from './ports/clock';
import type { CompressorPort, CryptoPort } from './ports/crypto';
import type { JiraPort } from './ports/jira';
import type { LoggerPort } from './ports/logger';
import type { QueuePort } from './ports/queue';
import type { StoragePort } from './ports/storage';

/** Everything a use-case needs from the outside world. Composition root: `src/handlers` (real) / tests (fakes). */
export interface AppDeps {
  storage: StoragePort;
  queue: QueuePort;
  jira: JiraPort;
  clock: ClockPort;
  logger: LoggerPort;
  crypto: CryptoPort;
  compressor: CompressorPort;
}

/** The authenticated caller as given by the Forge runtime `context` (NEVER from request payloads). */
export interface Principal {
  accountId: string;
}
