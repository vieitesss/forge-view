// The owner's GitHub login as both front ends know it: one attempt in flight at a time, the
// latest success published, and a failed attempt asked for again by the next caller. It gates
// nothing (D1): a front end that renders before it lands shows no login, and a later render
// shows the one it has by then.

import { viewer } from "./github/index.ts";

export interface Login {
  /** The login as last read; null until an attempt succeeds. */
  current(): string | null;
  /** Asks for the login, sharing the attempt already in flight. */
  ask(): Promise<string>;
}

export function createLogin(ask: () => Promise<string> = viewer): Login {
  let login: string | null = null;
  let pending: Promise<string> | null = null;
  let read = false;
  return {
    current: () => login,
    ask: () => {
      if (pending !== null) return pending;
      const asked = ask();
      pending = asked;
      // The startup reading is the one the website shows; a later attempt is the poller's.
      if (!read) {
        read = true;
        asked.then(
          (value) => {
            login = value;
          },
          () => {},
        );
      }
      asked.catch(() => {
        // A failed attempt is asked for again, rather than cached as a failure.
        if (pending === asked) pending = null;
      });
      return asked;
    },
  };
}
