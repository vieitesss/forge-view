import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { claimFrontEnd } from "./front-end.ts";

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

/** The pid file a store of this path claims, in a fresh temporary directory. */
const claimedStore = (): { path: string; pidFile: string; written: () => string } => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-front-end-"));
  dirs.push(dir);
  const path = join(dir, "forge-view.db");
  return { path, pidFile: `${path}.pid`, written: () => readFileSync(`${path}.pid`, "utf8") };
};

// The test runner's parent is alive for as long as this test runs, and is not this process, so it
// stands in for another front end that is still serving.
const liveFrontEnd = (): number => process.ppid;

/** A process this test started and let exit: its pid is free again, like a front end that died. */
const deadFrontEnd = (): number => spawnSync(process.execPath, ["-e", ""]).pid;

test("no pid file is no conflict, and the claim leaves this process's pid behind", () => {
  const { path, pidFile, written } = claimedStore();

  const claim = claimFrontEnd(path);

  expect(claim.otherPids).toEqual([]);
  expect(written()).toBe(`${process.pid}\n`);
  claim.release();
  expect(() => readFileSync(pidFile)).toThrow();
});

test("another live front end is reported, and the claim writes its pid beside that one", () => {
  const { path, written } = claimedStore();
  const live = liveFrontEnd();
  writeFileSync(`${path}.pid`, `${live}\n`);

  const claim = claimFrontEnd(path);

  expect(claim.otherPids).toEqual([live]);
  expect(written()).toBe(`${live}\n${process.pid}\n`);
});

test("every other live front end is reported, not just the first", () => {
  const { path } = claimedStore();
  const live = liveFrontEnd();
  // A second live pid the file names: a process this test starts and keeps alive.
  const child = Bun.spawn({ cmd: [process.execPath, "-e", "setTimeout(() => {}, 30000)"], stdout: "ignore" });
  try {
    writeFileSync(`${path}.pid`, `${live}\n${child.pid}\n`);

    const claim = claimFrontEnd(path);

    expect(claim.otherPids).toHaveLength(2);
    expect(claim.otherPids).toContain(live);
    expect(claim.otherPids).toContain(child.pid);
  } finally {
    child.kill();
  }
});

test("a pid file naming a dead process is not a conflict", () => {
  const { path, written } = claimedStore();
  writeFileSync(`${path}.pid`, `${deadFrontEnd()}\n`);

  const claim = claimFrontEnd(path);

  expect(claim.otherPids).toEqual([]);
  expect(written()).toBe(`${process.pid}\n`);
});

test("a garbage pid file is not a conflict", () => {
  const { path, written } = claimedStore();
  writeFileSync(`${path}.pid`, "not a pid\n");

  const claim = claimFrontEnd(path);

  expect(claim.otherPids).toEqual([]);
  expect(written()).toBe(`${process.pid}\n`);
});

test("a second front end exiting leaves the first one's claim, so a third start still warns", () => {
  const { path, pidFile, written } = claimedStore();
  const first = liveFrontEnd();
  writeFileSync(pidFile, `${first}\n`);

  const second = claimFrontEnd(path);
  expect(second.otherPids).toEqual([first]);
  // The second front end exits cleanly, or dies on a port clash.
  second.release();

  const third = claimFrontEnd(path);
  expect(third.otherPids).toEqual([first]);
  expect(written()).toBe(`${first}\n${process.pid}\n`);
});

test("a front end that died without releasing leaves no claim behind", () => {
  const { path, written } = claimedStore();
  const first = liveFrontEnd();
  // The first front end is serving; the second one crashed before it could release.
  writeFileSync(`${path}.pid`, `${first}\n${deadFrontEnd()}\n`);

  const claim = claimFrontEnd(path);

  expect(claim.otherPids).toEqual([first]);
  expect(written()).toBe(`${first}\n${process.pid}\n`);
});

test("a front end that exited is dropped while the one still serving is found", () => {
  const { path, written } = claimedStore();
  const live = liveFrontEnd();
  writeFileSync(`${path}.pid`, `${deadFrontEnd()}\n${live}\n`);

  const claim = claimFrontEnd(path);

  expect(claim.otherPids).toEqual([live]);
  expect(written()).toBe(`${live}\n${process.pid}\n`);
});

test("release drops only this process's pid, keeping the front ends still serving", () => {
  const { path, pidFile } = claimedStore();
  const claim = claimFrontEnd(path);
  const live = liveFrontEnd();
  writeFileSync(pidFile, `${live}\n${process.pid}\n`);

  claim.release();

  expect(readFileSync(pidFile, "utf8")).toBe(`${live}\n`);
});
