// One live front end per store is the usual case, and a second one is worth a warning, never a
// refusal (ADR 0006). Each front end leaves one file per process under `<store path>.front-ends/`,
// named by its pid and holding what it is, so one that starts can say who was already there and one
// that exits removes only its own file.

import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/** Which front end runs against a store: the website, or the TUI. */
export type FrontEndKind = "web" | "tui";

/** A front end running against a store. */
export interface FrontEnd {
  pid: number;
  kind: FrontEndKind;
}

/** What one front end holds on a store, from just after it starts until it exits. */
export interface FrontEndClaim {
  /** The other live front ends that already had the store: empty when this one is alone. */
  others: FrontEnd[];
  /** Removes this process's file, leaving the front ends that are still running. */
  release(): void;
}

const KINDS: readonly string[] = ["web", "tui"];

/** Whether the process is still there. A pid nobody may signal counts as gone. */
export const live = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** What a live front end's file says it is, or null for a file this app did not write. */
const kindOf = (path: string): FrontEndKind | null => {
  let held: string;
  try {
    held = readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
  return KINDS.includes(held) ? (held as FrontEndKind) : null;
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
    const held = kindOf(path);
    if (held !== null) frontEnds.push({ pid, kind: held });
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
 * Claims a store for this process as the front end `kind`, and reports the other live front ends
 * that already had it. The file of a process that is gone is dropped on the way, so a store that
 * outlived a crash says nothing. `:memory:` is one process's own database: nothing to claim.
 */
export function claimFrontEnd(storePath: string, kind: FrontEndKind): FrontEndClaim {
  // Presence is advisory (ADR 0006), so a store whose directory cannot be made or written still runs.
  const alone = (): FrontEndClaim => ({ others: [], release: () => {} });
  if (storePath === ":memory:") return alone();
  const dir = `${storePath}.front-ends`;
  try {
    mkdirSync(dir, { recursive: true });
    const mine = `${dir}/${process.pid}`;
    const others = claimsIn(dir).filter((frontEnd) => frontEnd.pid !== process.pid);
    writeFileSync(mine, kind);
    return { others, release: () => rmSync(mine, { force: true }) };
  } catch {
    return alone();
  }
}

/** The words a front end says when another one already has the store. */
export const frontEndWarning = (other: FrontEnd): string =>
  `The ${other.kind === "web" ? "website" : "TUI"} (pid ${other.pid}) also uses this store: both poll GitHub`;

/** Says, on the console, what a claim found: the website's way of warning (the TUI has a footer). */
export function warnFrontEnds(claim: FrontEndClaim): void {
  for (const other of claim.others) console.log("warning: " + frontEndWarning(other));
}
