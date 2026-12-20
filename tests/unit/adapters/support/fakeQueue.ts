import type { QueueClient, QueueConstructor, QueueSdkEvent } from '@/adapters/forge/queue';

// The real @forge/events error classes do not set `name`; classification relies on constructor names.
export class EventsError extends Error {}
export class InvalidPushSettingsError extends EventsError {}
export class InvalidQueueNameError extends EventsError {}
export class InvalidPayloadError extends EventsError {}
export class TooManyEventsError extends EventsError {}
export class PayloadTooBigError extends EventsError {}
export class NoEventsToPushError extends EventsError {}
export class RateLimitError extends EventsError {}
export class PartialSuccessError extends EventsError {
  constructor(
    message: string,
    public result: { jobId: string },
    public failedEvents: { errorMessage: string; event: unknown }[],
  ) {
    super(message);
  }
}
export class InternalServerError extends EventsError {
  constructor(
    message: string,
    public errorCode?: number,
    public details?: string,
  ) {
    super(message);
  }
}
export class InvocationLimitReachedError extends EventsError {}

export interface FakeQueueHarness {
  Queue: QueueConstructor;
  /** One entry per `push` call: the events array exactly as handed to the SDK. */
  pushes: QueueSdkEvent[][];
  constructedWith: { key: string }[];
  /** Throw this for the Nth (0-based) push call when it returns a value. */
  failWhen?: (callIndex: number, events: QueueSdkEvent[]) => unknown;
}

export function createFakeQueue(): FakeQueueHarness {
  const h: FakeQueueHarness = {
    pushes: [],
    constructedWith: [],
    Queue: class implements QueueClient {
      constructor(params: { key: string }) {
        h.constructedWith.push(params);
        if (!/^[a-zA-Z0-9-_]+$/.test(params.key)) throw new InvalidQueueNameError('bad queue name');
      }
      push(events: QueueSdkEvent[]): Promise<{ jobId: string }> {
        const index = h.pushes.length;
        h.pushes.push(events);
        const f = h.failWhen?.(index, events);
        if (f !== undefined) return Promise.reject(f instanceof Error ? f : new Error('non-error'));
        return Promise.resolve({ jobId: `job-${index}` });
      }
    },
  };
  return h;
}
