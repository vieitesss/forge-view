import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claimFrontEnd, frontEndWarning, frontEndsOn, warnFrontEnds, type FrontEnd } from "./front-end.ts";

const scratch = mkdtempSync(join(tmpdir(), "forge-view-front-ends-"));
afterEach(() => {
  for (const name of readdirSync(scratch)) rmSync(join(scratch, name), { recursive: true, force: true });
});

/** A store path nothing else in this test holds. */
let n = 0;
const storePath = (): string => join(scratch, `store-${++n}.db`);
const dirOf = (path: string): string => `${path}.front-ends`;

/** A pid of a process that is gone, with its own file: what a crash leaves behind. */
const deadPid = async (): Promise<number> => {
  const child = Bun.spawn(["sleep", "0"]);
  const pid = child.pid;
  await child.exited;
  return pid;
};

/** The order this test compares in: by pid. The store's list is in the order the directory reads,
 * which no test can name and which is not the order the two front ends claimed in, so the pairs of
 * pid and kind are sorted before they are compared. */
const byPid = (first: { pid: number }, second: { pid: number }): number => first.pid - second.pid;

/** Another front end already on the store: a live process, and the file it would have written. */
const otherFrontEnd = (path: string, held: string): ReturnType<typeof Bun.spawn> => {
  const child = Bun.spawn(["sleep", "30"]);
  mkdirSync(dirOf(path), { recursive: true });
  writeFileSync(join(dirOf(path), String(child.pid)), held);
  return child;
};

test("a front end alone on its store says so, and leaves one file naming it", () => {
  const path = storePath();

  const claim = claimFrontEnd(path, "web");

  expect(claim.others).toEqual([]);
  expect(readFileSync(join(dirOf(path), String(process.pid)), "utf8")).toBe("web");
});

test("a second front end finds the first one's pid and what it is, and both files stay", () => {
  const path = storePath();
  const other = otherFrontEnd(path, "web");

  const claim = claimFrontEnd(path, "tui");

  expect(claim.others).toEqual([{ pid: other.pid, kind: "web" }]);
  expect(frontEndWarning(claim.others[0]!)).toBe(`The website (pid ${other.pid}) also uses this store: both poll GitHub`);
  expect(readdirSync(dirOf(path)).sort()).toEqual([String(process.pid), String(other.pid)].sort());
  other.kill();
});

test("a TUI the website finds is called the TUI, in the same sentence", () => {
  const path = storePath();
  const other = otherFrontEnd(path, "tui");

  const claim = claimFrontEnd(path, "web");

  expect(frontEndWarning(claim.others[0]!)).toBe(`The TUI (pid ${other.pid}) also uses this store: both poll GitHub`);
  other.kill();
});

test("the file of a process that is gone is dropped, so a store that outlived a crash warns of nothing", async () => {
  const path = storePath();
  const dead = await deadPid();
  mkdirSync(dirOf(path), { recursive: true });
  writeFileSync(join(dirOf(path), String(dead)), "web");

  const claim = claimFrontEnd(path, "web");

  expect(claim.others).toEqual([]);
  expect(existsSync(join(dirOf(path), String(dead)))).toBe(false);
});

test("a file this app did not write names no front end, and is left alone", () => {
  const path = storePath();
  const other = otherFrontEnd(path, "something else");

  const claim = claimFrontEnd(path, "web");

  expect(claim.others).toEqual([]);
  expect(existsSync(join(dirOf(path), String(other.pid)))).toBe(true);
  other.kill();
});

test("the front ends on a store are the live ones, and a crashed one's file goes, not the store's", async () => {
  const path = storePath();
  // The two claim in an order of their own, and the store's list is in the directory's order, which
  // is neither: this pins which pid is which front end instead of trusting either.
  const tui = otherFrontEnd(path, "tui");
  const website = otherFrontEnd(path, "web");
  expect(tui.pid).toBeLessThan(website.pid);
  const dead = await deadPid();
  writeFileSync(join(dirOf(path), String(dead)), "web");

  const found = frontEndsOn(path).sort(byPid);
  const claimed: FrontEnd[] = [
    { pid: website.pid, kind: "web" },
    { pid: tui.pid, kind: "tui" },
  ];

  expect(found).toEqual(claimed.sort(byPid));
  expect(existsSync(join(dirOf(path), String(dead)))).toBe(false);
  // Reading who is there claims nothing: the process reading leaves no file of its own.
  expect(existsSync(join(dirOf(path), String(process.pid)))).toBe(false);
  website.kill();
  tui.kill();
});

test("a store nobody has claimed has no front end on it, and one never claimed says the same", () => {
  const path = storePath();

  expect(frontEndsOn(path)).toEqual([]);
  claimFrontEnd(path, "web").release();
  expect(frontEndsOn(":memory:")).toEqual([]);
});

test("release removes this front end's file and leaves the other one's", () => {
  const path = storePath();
  const other = otherFrontEnd(path, "tui");

  claimFrontEnd(path, "web").release();

  expect(readdirSync(dirOf(path))).toEqual([String(other.pid)]);
  other.kill();
});

test("an in-memory store registers nothing and names no other front end", () => {
  const claim = claimFrontEnd(":memory:", "web");

  expect(claim.others).toEqual([]);
  claim.release();
  expect(existsSync(":memory:.front-ends")).toBe(false);
});

test("the website says a second front end's warning on the console, one line each", () => {
  const path = storePath();
  const first = otherFrontEnd(path, "tui");
  const second = otherFrontEnd(path, "tui");
  const logged: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => logged.push(args.join(" "));
  try {
    warnFrontEnds(claimFrontEnd(path, "web"));
  } finally {
    console.log = original;
  }

  expect(logged.sort()).toEqual(
    [
      `warning: The TUI (pid ${first.pid}) also uses this store: both poll GitHub`,
      `warning: The TUI (pid ${second.pid}) also uses this store: both poll GitHub`,
    ].sort(),
  );
  first.kill();
  second.kill();
});

test("a presence directory that cannot be made says nothing and holds nothing", () => {
  const parent = join(scratch, "read-only");
  mkdirSync(parent);
  chmodSync(parent, 0o555);
  try {
    const claim = claimFrontEnd(join(parent, "store.db"), "tui");

    expect(claim.others).toEqual([]);
    claim.release();
    expect(readdirSync(parent)).toEqual([]);
  } finally {
    chmodSync(parent, 0o755);
  }
});

test("a presence directory that cannot be written says nothing and holds nothing", () => {
  const path = storePath();
  mkdirSync(dirOf(path), { recursive: true });
  chmodSync(dirOf(path), 0o555);
  try {
    const claim = claimFrontEnd(path, "tui");

    expect(claim.others).toEqual([]);
    claim.release();
    expect(readdirSync(dirOf(path))).toEqual([]);
  } finally {
    chmodSync(dirOf(path), 0o755);
  }
});

test("the directory is made beside the store, and a second claim on a store with one file works", () => {
  const path = storePath();
  mkdirSync(dirOf(path), { recursive: true });

  const first = claimFrontEnd(path, "tui");
  const second = claimFrontEnd(path, "tui");

  expect(first.others).toEqual([]);
  expect(second.others).toEqual([]);
  expect(readFileSync(join(dirOf(path), String(process.pid)), "utf8")).toBe("tui");
});
