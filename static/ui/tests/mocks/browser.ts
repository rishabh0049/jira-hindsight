/* eslint-disable @typescript-eslint/no-empty-function -- intentional no-op browser stubs */
/** jsdom lacks several browser APIs the UI touches. Installed once from tests/setup.ts. */

type Listener = (e: MediaQueryListEvent) => void;

interface MediaController {
  set(query: string, value: boolean): void;
  reset(): void;
}

const listeners = new Map<string, Set<Listener>>();
const matches = new Map<string, boolean>();

const controller: MediaController = {
  set(query, value) {
    matches.set(query, value);
    for (const cb of listeners.get(query) ?? [])
      cb({ matches: value, media: query } as MediaQueryListEvent);
  },
  reset() {
    matches.clear();
  },
};

function matchMedia(query: string): MediaQueryList {
  const list = listeners.get(query) ?? new Set<Listener>();
  listeners.set(query, list);
  const mql = {
    get matches(): boolean {
      return matches.get(query) ?? false;
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, cb: Listener) => list.add(cb),
    removeEventListener: (_type: string, cb: Listener) => list.delete(cb),
    addListener: (cb: Listener) => list.add(cb),
    removeListener: (cb: Listener) => list.delete(cb),
    dispatchEvent: () => true,
  };
  return mql as unknown as MediaQueryList;
}

export function installBrowserMocks(): void {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: matchMedia,
  });

  if (typeof globalThis.ResizeObserver === 'undefined') {
    class ResizeObserverMock {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: ResizeObserverMock,
    });
  }

  Object.defineProperty(window, 'scrollTo', {
    configurable: true,
    writable: true,
    value: () => undefined,
  });

  // Vitest's own createObjectURL cannot read jsdom Blobs; always stub it.
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => 'blob:mock',
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => undefined,
  });

  // jsdom's HTMLElement has no layout, but `inert` / `hidden` are plain attributes: nothing to polyfill.
}

/** `setMediaMatch('(prefers-color-scheme: dark)', true)` flips the mocked query and notifies listeners. */
export function setMediaMatch(query: string, value: boolean): void {
  controller.set(query, value);
}

export function resetMediaMatch(): void {
  controller.reset();
}
