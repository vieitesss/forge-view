// One live front end per store is the usual case, and a second one is worth a warning, never a
// refusal (ADR 0006). Each front end leaves one file per process under `<store path>.front-ends/`,
// named by its pid, so one that starts can say who was already there and one that exits removes only
// its own file.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/** A front end running against a store. */
export interface FrontEnd {
  pid: number;
}

/** What one front end holds on a store, from just after it starts until it exits. */
export interface FrontEndClaim {
  /** The other live front ends that already had the store: empty when this one is alone. */
  others: FrontEnd[];
  /** Removes this process's file, leaving the front ends that are still running. */
  release(): void;
}

/** Whether the process is still there. A pid nobody may signal counts as gone. */
export const live = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What a claim's file holds: a file holding anything else is not one this app wrote. */
const CLAIMED = "tui";

/** What a live front end's file holds, or false for a file this app did not write. */
const claimed = (path: string): boolean => {
  try {
    return readFileSync(path, "utf8").trim() === CLAIMED;
  } catch {
    return false;
  }
};

/**
 * The live claims in a store's front-ends directory, in the order the files are read. The file of a
 * process that is gone is dropped on the way, so a store that outlived a crash says nothing.
 */
const claimsIn = (dir: string): FrontEnd[] => {
  const frontEnds: FrontEnd[] = [];
  for (const name of readdirSync(dir)) {
    const path = `${dir}/${name}`;
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!live(pid)) {
      rmSync(path, { force: true });
      continue;
    }
    if (claimed(path)) frontEnds.push({ pid });
  }
  return frontEnds;
};

/**
 * Every front end now running against the store, read from the files they leave. Reading claims
 * nothing: the caller leaves no file of its own. `:memory:` is one process's own database.
 */
export function frontEndsOn(storePath: string): FrontEnd[] {
  if (storePath === ":memory:") return [];
  try {
    return claimsIn(`${storePath}.front-ends`);
  } catch {
    return [];
  }
}

/**
 * Claims a store for this process, and reports the other live front ends that already had it. The
 * file of a process that is gone is dropped on the way, so a store that outlived a crash says
 * nothing. `:memory:` is one process's own database: nothing to claim.
 */
export function claimFrontEnd(storePath: string): FrontEndClaim {
  // Presence is advisory (ADR 0006), so a store whose directory cannot be made or written still runs.
  const alone = (): FrontEndClaim => ({ others: [], release: () => {} });
  if (storePath === ":memory:") return alone();
  const dir = `${storePath}.front-ends`;
  try {
    mkdirSync(dir, { recursive: true });
    const mine = `${dir}/${process.pid}`;
    const others = claimsIn(dir).filter((frontEnd) => frontEnd.pid !== process.pid);
    writeFileSync(mine, CLAIMED);
    return { others, release: () => rmSync(mine, { force: true }) };
  } catch {
    return alone();
  }
}

/** The words a front end says when another one already has the store. */
export const frontEndWarning = (other: FrontEnd): string =>
  `The TUI (pid ${other.pid}) also uses this store: both poll GitHub`;
