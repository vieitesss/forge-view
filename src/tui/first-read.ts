// The first read of one commit's data, as the History and Files panes each run it: which SHA is
// wanted, the read on its way, and the SHA the poller backed off or the last read failed for. One
// tagged state keeps a read and its failure from disagreeing.

import type { Clock } from "../clock.ts";
import { RateLimited, type GhTransport } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import type { RefreshPoller } from "./screen.ts";

export type FirstReadState =
  | { kind: "idle" }
  | { kind: "reading"; sha: string }
  | { kind: "backed-off"; sha: string }
  | { kind: "failed"; sha: string; message: string };

/** What both Code panes' first reads run through. */
export interface CommitReadDeps {
  store: Store;
  repo: string;
  poller: Pick<RefreshPoller, "status" | "backOff">;
  clock: Clock;
  redraw: () => void;
  githubTransport?: GhTransport;
}

/** One SHA-keyed first read: its state, the SHA wanted, and the operations both panes run. */
export function createFirstRead<T>(
  deps: CommitReadDeps,
  actions: { read(sha: string, keep: () => boolean): Promise<T | null>; adopt(sha: string, value: T): void },
) {
  let state: FirstReadState = { kind: "idle" };
  let wanted: string | null = null;
  let generation = 0;
  let pending: Promise<void> | null = null;

  function stoppedFor(): string | null {
    return state.kind === "backed-off" || state.kind === "failed" ? state.sha : null;
  }

  function forget(): void {
    if (state.kind === "backed-off" || state.kind === "failed") state = { kind: "idle" };
  }

  function start(sha: string): Promise<void> {
    if (deps.poller.status().backedOffUntil !== null) {
      if (stoppedFor() !== sha) state = { kind: "backed-off", sha };
      return Promise.resolve();
    }
    const mine = ++generation;
    state = { kind: "reading", sha };
    const run = (async (): Promise<void> => {
      try {
        const value = await actions.read(sha, () => mine === generation && wanted === sha);
        if (mine !== generation || wanted !== sha || value === null) return;
        actions.adopt(sha, value);
      } catch (failure) {
        if (mine !== generation || wanted !== sha) return;
        const message = failure instanceof Error ? failure.message : String(failure);
        if (failure instanceof RateLimited) deps.poller.backOff(failure);
        state = { kind: "failed", sha, message };
      } finally {
        if (mine === generation) {
          if (state.kind === "reading") state = { kind: "idle" };
          pending = null;
          deps.redraw();
        }
      }
    })();
    pending = run;
    return run;
  }

  function clear(): void {
    generation += 1;
    state = { kind: "idle" };
    wanted = null;
    pending = null;
  }

  return {
    wanted: () => wanted,
    want: (sha: string | null) => {
      wanted = sha;
    },
    state: () => state,
    reading: (sha: string) => state.kind === "reading" && state.sha === sha,
    stoppedFor,
    forget,
    pending: () => pending,
    start,
    clear,
  };
}
