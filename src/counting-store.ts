// A store that counts the calls made through it, for the tests that hold a screen to one read of
// the store per pass. Shared by src/tui/home.test.ts and src/tui/search-screen.test.ts.

import type { Store } from "./store/index.ts";

/** A store, and how many times each of its methods has been called through it. */
export interface CountingStore {
  /** The store the code under test reads: every call through it is counted. */
  store: Store;
  /** How many times `name` has been called since this was made, or since the last `reset`. */
  calls: (name: keyof Store) => number;
  /** Forgets every count taken so far. */
  reset: () => void;
}

export const countingStore = (inner: Store): CountingStore => {
  const counts = new Map<string, number>();
  return {
    store: new Proxy(inner, {
      get(target, name, receiver) {
        const value = Reflect.get(target, name, receiver) as unknown;
        if (typeof value !== "function" || typeof name === "symbol") return value;
        return (...args: unknown[]): unknown => {
          counts.set(name, (counts.get(name) ?? 0) + 1);
          return (value as (...rest: unknown[]) => unknown).apply(target, args);
        };
      },
    }),
    calls: (name) => counts.get(name) ?? 0,
    reset: () => counts.clear(),
  };
};
