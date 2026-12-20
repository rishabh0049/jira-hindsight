/** Operational constants of the sync pipeline. */
export const SYNC = {
  QUEUE_CONCURRENCY_LIMIT: 3,
  /** `timeoutSeconds` of the `sync-consumer` function in manifest.yml — keep in sync (tested). */
  CONSUMER_TIMEOUT_SECONDS: 300,
  /** Run stuck without progress this long ⇒ watchdog acts. */
  STALE_RUN_MS: 30 * 60_000,
  /** A full resync is forced when the last full sync is older than this. */
  FULL_RESYNC_MS: 7 * 24 * 3_600_000,
  /** Poll interval of the self-requeueing finalize event. */
  FINALIZE_POLL_SECONDS: 60,
  /** After this many polls without completion the finalizer stops waiting (watchdog takes over). */
  FINALIZE_MAX_ATTEMPTS: 180,
  /** Poison chunk: give up after this many deliveries (platform retries) — plan/05 §3.2. */
  POISON_RETRY_COUNT: 3,
  /** A deadline continuation chain longer than this is treated as a dead chunk (no progress). */
  MAX_CHUNK_PARTS: 6,
  /** Discovery safety valve (pages of ids). */
  MAX_DISCOVERY_PAGES: 60,
  DISCOVERY_PAGE_SIZE: 5000,
  /** Sync Jira call timeout. */
  JIRA_TIMEOUT_MS: 20_000,
  /** Push rate: Forge allows 500 events/min/install — stagger beyond this per-minute batch. */
  PUSH_EVENTS_PER_MINUTE: 400,
  /** Seconds between fan-out waves (a full push-rate window plus slack). */
  PUSH_WAVE_SECONDS: 61,
  WATCHDOG_MAX_REPUSH: 2,
} as const;
