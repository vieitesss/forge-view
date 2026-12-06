// One live Front end per store is the usual case, and a second one is worth a warning, never a
// refusal. The pid file beside the store names every front end that claims it, one pid per line,
// so a front end that starts can say who is already there and one that exits takes only its own pid.

import { readFileSync, rmSync, writeFileSync } from "node:fs";

/** What a Front end holds on a store from starting to exiting. */
export interface FrontEndClaim {
  /** The pids of the other live Forge View front ends on this store; empty when this one is alone. */
  otherPids: number[];
  /** Drops this process's pid from the file, leaving the front ends that are still serving. */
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

/**
 * The pids a pid file names, one per line. A missing or unreadable file, a garbage line and a pid
 * named twice are left out, so the pids that come back are the ones worth writing again.
 */
const namedPids = (path: string): number[] => {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const pids = text.split("\n").map((line) => Number(line.trim()));
  return [...new Set(pids.filter((pid) => Number.isInteger(pid) && pid > 0))];
};

/** Writes `pids` one per line, and removes the file when there is none left to name. */
const writePids = (path: string, pids: number[]): void => {
  if (pids.length === 0) rmSync(path, { force: true });
  else writeFileSync(path, pids.map((pid) => `${pid}\n`).join(""));
};

/**
 * Claims `storePath`'s pid file for this process, reporting the other live front ends that already
 * had the store. A dead pid or a garbage line the file still names is not a conflict: it is dropped
 * and the file goes on naming the live front ends plus this one.
 */
export function claimFrontEnd(storePath: string): FrontEndClaim {
  const path = `${storePath}.pid`;
  const otherPids = namedPids(path).filter((pid) => pid !== process.pid && live(pid));
  writePids(path, [...otherPids, process.pid]);
  return {
    otherPids,
    release: () => writePids(path, namedPids(path).filter((pid) => pid !== process.pid)),
  };
}
