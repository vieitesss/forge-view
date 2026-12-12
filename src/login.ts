// The owner's GitHub login: one attempt in flight at a time, a success kept, and a failed attempt
// asked for again by the next caller. It gates nothing (D1): the poller asks for it each time it
// marks In-flight PRs.

import { viewer } from "./github/index.ts";

export interface Login {
  /** Asks for the login, sharing the attempt already in flight or the one that succeeded. */
  ask(): Promise<string>;
}

export function createLogin(ask: () => Promise<string> = viewer): Login {
  let pending: Promise<string> | null = null;
  return {
    ask: () => {
      if (pending !== null) return pending;
      const asked = ask();
      pending = asked;
      asked.catch(() => {
        // A failed attempt is asked for again, rather than cached as a failure.
        if (pending === asked) pending = null;
      });
      return asked;
    },
  };
}
