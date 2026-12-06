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

test("no pid file is no conflict, and the claim leaves this process's pid behind", () => {
  const { path, pidFile, written } = claimedStore();

  const claim = claimFrontEnd(path);

  expect(claim.otherPid).toBeNull();
  expect(written()).toBe(String(process.pid));
  claim.release();
  expect(() => readFileSync(pidFile)).toThrow();
});

test("a pid file naming another live process is reported, and the claim still takes the file over", () => {
  const { path, written } = claimedStore();
  // The test runner's parent is alive for as long as this test runs, and is not this process.
  writeFileSync(`${path}.pid`, `${process.ppid}\n`);

  const claim = claimFrontEnd(path);

  expect(claim.otherPid).toBe(process.ppid);
  expect(written()).toBe(String(process.pid));
});

test("a pid file naming a dead process is not a conflict", () => {
  const { path, written } = claimedStore();
  // A process this test started and let exit: its pid is free again.
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  writeFileSync(`${path}.pid`, String(dead));

  const claim = claimFrontEnd(path);

  expect(claim.otherPid).toBeNull();
  expect(written()).toBe(String(process.pid));
});

test("a garbage pid file is not a conflict", () => {
  const { path, written } = claimedStore();
  writeFileSync(`${path}.pid`, "not a pid\n");

  const claim = claimFrontEnd(path);

  expect(claim.otherPid).toBeNull();
  expect(written()).toBe(String(process.pid));
});

test("release keeps a pid file another front end wrote after the claim", () => {
  const { path, pidFile } = claimedStore();
  const claim = claimFrontEnd(path);
  writeFileSync(pidFile, `${process.ppid}\n`);

  claim.release();

  expect(readFileSync(pidFile, "utf8")).toBe(`${process.ppid}\n`);
});
