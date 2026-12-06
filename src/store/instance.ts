// One live Front end per store is the usual case, and a second one is worth a warning, never a
// refusal. A front end claims `<db path>.pid` when it starts serving; the file names the process
// that owns the store right now, so the next one to start can say who was already there.

import { readFileSync, rmSync, writeFileSync } from "node:fs";

/** What a Front end holds on a store from starting to exiting. */
export interface InstanceClaim {
  /** The pid of another live Forge View front end on this store, or null when this one is alone. */
  otherPid: number | null;
  /** Removes the pid file, but only while it still names this process. */
  release(): void;
}

const live = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The pid a pid file names; null when the file is missing, unreadable or holds no pid. */
const namedPid = (path: string): number | null => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return null;
  }
  const pid = Number(text.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
};

/**
 * Claims `storePath`'s pid file for this process, reporting another live front end that already
 * had the store. A missing file, a dead pid or a garbage file is not a conflict: the file is
 * overwritten with this process's pid either way.
 */
export function claimInstance(storePath: string): InstanceClaim {
  const path = `${storePath}.pid`;
  const named = namedPid(path);
  const otherPid = named !== null && named !== process.pid && live(named) ? named : null;
  writeFileSync(path, String(process.pid));
  return {
    otherPid,
    release: () => {
      // A front end that started after this one owns the file now; leave its claim alone.
      if (namedPid(path) === process.pid) rmSync(path, { force: true });
    },
  };
}
