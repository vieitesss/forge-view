import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { exitWithin, fresh } from "./sandbox.ts";

const scratch = mkdtempSync(join(tmpdir(), "forge-view-sandbox-"));
afterEach(() => {
  for (const name of readdirSync(scratch)) rmSync(join(scratch, name), { recursive: true, force: true });
});

/** A store path nothing else in this test holds, with the three files WAL leaves behind. */
let n = 0;
const storePath = (): string => {
  const path = join(scratch, `store-${++n}.db`);
  for (const suffix of ["", "-wal", "-shm"]) writeFileSync(path + suffix, "held");
  return path;
};
const files = (path: string): boolean[] => ["", "-wal", "-shm"].map((suffix) => existsSync(path + suffix));

/** Another front end on the store: a live process, and the claim file it would have written. */
const otherFrontEnd = (path: string, kind: string): ReturnType<typeof Bun.spawn> => {
  const child = Bun.spawn(["sleep", "30"]);
  mkdirSync(`${path}.front-ends`, { recursive: true });
  writeFileSync(join(`${path}.front-ends`, String(child.pid)), kind);
  return child;
};

test("the server stop just stopped is not gone the moment it is told, so stop waits for it", async () => {
  // A process that is gone answers at once.
  const child = Bun.spawn(["sleep", "0"]);
  const pid = child.pid;
  await child.exited;
  const quick = Date.now();
  expect(await exitWithin(pid, 5000)).toBe(true);
  expect(Date.now() - quick).toBeLessThan(5000);

  // A process that is still there is not waited for forever.
  const started = Date.now();
  expect(await exitWithin(process.pid, 200)).toBe(false);
  expect(Date.now() - started).toBeGreaterThanOrEqual(200);
});

test("--fresh deletes the sandbox store when no front end has it open", () => {
  const path = storePath();

  expect(fresh(path)).toEqual([]);

  expect(files(path)).toEqual([false, false, false]);
});

test("--fresh deletes nothing while another front end holds the store, and names it", () => {
  const path = storePath();
  const tui = otherFrontEnd(path, "tui");

  expect(fresh(path)).toEqual([{ pid: tui.pid, kind: "tui" }]);

  expect(files(path)).toEqual([true, true, true]);
  tui.kill();
});
