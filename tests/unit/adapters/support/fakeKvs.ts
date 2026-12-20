/* eslint-disable @typescript-eslint/only-throw-error -- fakes deliberately throw non-Error values */
import type {
  KvsClient,
  KvsSetOptions,
  KvsTransactionBuilder,
  KvsTtl,
} from '@/adapters/forge/kvsStorage';

/** Mirrors the SDK's ForgeKvsAPIError shape (code/message/responseDetails.status) without importing the SDK. */
export class FakeKvsApiError extends Error {
  readonly code: string;
  readonly responseDetails: { status: number; statusText: string };
  constructor(status: number, code: string, message = code) {
    super(message);
    this.name = 'ForgeKvsError';
    this.code = code;
    this.responseDetails = { status, statusText: String(status) };
  }
}

export interface FakeKvs extends KvsClient {
  store: Map<string, unknown>;
  ttls: Map<string, KvsTtl>;
  /** Every SDK call in order, e.g. `get:a`, `set:a`, `delete:a`, `transact:3`. */
  calls: string[];
  setOptionsSeen: (KvsSetOptions | undefined)[];
  maxInFlight: number;
  /** Throw this (once per matching call) when `match` returns true. */
  failWhen?: (op: string, key: string) => unknown;
  /** Artificial latency per call (ms of event-loop ticks) to exercise parallelism. */
  latency?: () => Promise<void>;
}

export function createFakeKvs(): FakeKvs {
  let inFlight = 0;
  const kv: FakeKvs = {
    store: new Map(),
    ttls: new Map(),
    calls: [],
    setOptionsSeen: [],
    maxInFlight: 0,
    async get<T>(key: string) {
      return track(async () => {
        kv.calls.push(`get:${key}`);
        const f = kv.failWhen?.('get', key);
        if (f !== undefined) throw f;
        return kv.store.get(key) as T | undefined;
      });
    },
    async set(key, value, options) {
      return track(async () => {
        kv.calls.push(`set:${key}`);
        kv.setOptionsSeen.push(options);
        const f = kv.failWhen?.('set', key);
        if (f !== undefined) throw f;
        if (
          options &&
          'keyPolicy' in options &&
          options.keyPolicy === 'FAIL_IF_EXISTS' &&
          kv.store.has(key)
        ) {
          throw new FakeKvsApiError(409, 'KEY_ALREADY_EXISTS');
        }
        kv.store.set(key, structuredClone(value));
        if (options?.ttl) kv.ttls.set(key, options.ttl);
      });
    },
    async delete(key) {
      return track(async () => {
        kv.calls.push(`delete:${key}`);
        const f = kv.failWhen?.('delete', key);
        if (f !== undefined) throw f;
        kv.store.delete(key);
      });
    },
    transact() {
      const sets: { key: string; value: unknown; ttl?: KvsTtl }[] = [];
      const deletes: string[] = [];
      const tx: KvsTransactionBuilder = {
        set(key, value, _entity, options) {
          sets.push({ key, value, ...(options?.ttl ? { ttl: options.ttl } : {}) });
          return tx;
        },
        delete(key) {
          deletes.push(key);
          return tx;
        },
        async execute() {
          kv.calls.push(`transact:${sets.length + deletes.length}`);
          const f = kv.failWhen?.('transact', '');
          if (f !== undefined) throw f;
          for (const s of sets) {
            kv.store.set(s.key, structuredClone(s.value));
            if (s.ttl) kv.ttls.set(s.key, s.ttl);
          }
          for (const d of deletes) kv.store.delete(d);
        },
      };
      return tx;
    },
  };

  async function track<R>(fn: () => Promise<R>): Promise<R> {
    inFlight += 1;
    kv.maxInFlight = Math.max(kv.maxInFlight, inFlight);
    try {
      if (kv.latency) await kv.latency();
      return await fn();
    } finally {
      inFlight -= 1;
    }
  }
  return kv;
}
