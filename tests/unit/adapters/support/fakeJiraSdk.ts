/* eslint-disable @typescript-eslint/only-throw-error -- fakes deliberately throw non-Error values */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { route } from '@forge/api'; // pure URL builder with the real path-manipulation guard; no network
import type {
  JiraRequestInit,
  JiraRequester,
  JiraResponseLike,
  JiraRouteLike,
  JiraSdk,
} from '@/adapters/forge/jiraClient';

export interface FakeJiraCall {
  as: 'app' | 'user';
  method: string;
  /** Route value, e.g. `/rest/api/3/search/jql`. */
  url: string;
  body: unknown;
  headers: Record<string, string>;
  signal: AbortSignal | undefined;
}

export interface FakeReply {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  /** `.json()` rejects (truncated/garbage body). */
  badJson?: boolean;
  /** The request promise rejects with this (network error, SDK error, …). */
  throws?: unknown;
  /** The request never settles (hung SDK promise). */
  hang?: boolean;
}

export type FakeHandler = (call: FakeJiraCall, index: number) => FakeReply | Promise<FakeReply>;

export interface FakeJira {
  sdk: JiraSdk;
  calls: FakeJiraCall[];
}

export function headersOf(map: Record<string, string>): JiraResponseLike['headers'] {
  const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name) => lower.get(name.toLowerCase()) ?? null };
}

export function createFakeJira(handler: FakeHandler): FakeJira {
  const calls: FakeJiraCall[] = [];
  const requester = (as: 'app' | 'user'): JiraRequester => ({
    async requestJira(r: JiraRouteLike, init?: JiraRequestInit): Promise<JiraResponseLike> {
      const call: FakeJiraCall = {
        as,
        method: init?.method ?? 'GET',
        url: r.value,
        body: init?.body === undefined ? undefined : (JSON.parse(init.body) as unknown),
        headers: init?.headers ?? {},
        signal: init?.signal,
      };
      const index = calls.length;
      calls.push(call);
      const reply = await handler(call, index);
      if (reply.throws !== undefined) throw reply.throws;
      if (reply.hang) return new Promise<JiraResponseLike>(() => undefined);
      const status = reply.status ?? 200;
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: headersOf(reply.headers ?? {}),
        json: () =>
          reply.badJson
            ? Promise.reject(new SyntaxError('Unexpected end of JSON input'))
            : Promise.resolve(reply.json),
      };
    },
  });
  return {
    calls,
    sdk: {
      route: (template, ...params) => route(template, ...params),
      asApp: () => requester('app'),
      asUser: () => requester('user'),
    },
  };
}

const FIXTURE_DIR = resolve(import.meta.dirname, '../../../fixtures/jira');

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- caller-asserted fixture type
export function loadFixture<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURE_DIR, name), 'utf8')) as T;
}

export const OPTS_APP = { as: 'app', timeoutMs: 5000 } as const;
export const OPTS_USER = { as: 'user', timeoutMs: 5000 } as const;

/** A signal that aborts when `abort()` is called — deterministic stand-in for `AbortSignal.timeout`. */
export function manualTimeout(): {
  signalFactory: (ms: number) => AbortSignal;
  abort: () => void;
  lastMs: () => number | undefined;
} {
  const controller = new AbortController();
  let ms: number | undefined;
  return {
    signalFactory: (m) => {
      ms = m;
      return controller.signal;
    },
    abort: () => {
      controller.abort(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      );
    },
    lastMs: () => ms,
  };
}
