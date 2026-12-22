import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { holdingGateLock } from "./gate-lock.ts";

// Two callers in this process stand for two runs; test.test.ts drives the lock from real ones.

const root = mkdtempSync(join(tmpdir(), "forge-view-gate-lock-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const noWait = (text: string): void => {
  throw new Error(`waited: ${text}`);
};

test("a caller waits for the holder, and says so once", async () => {
  const path = join(root, "waits");
  const order: string[] = [];
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const first = holdingGateLock(path, noWait, async () => {
    held.resolve();
    await release.promise;
    order.push("first ends");
  });
  await held.promise;
  // A lock held by a database nothing refers to is freed by the collector.
  Bun.gc(true);

  const second = holdingGateLock(
    path,
    (text) => {
      order.push(text);
      waiting.resolve();
    },
    async () => {
      order.push("second starts");
    },
  );
  await waiting.promise;
  release.resolve();
  await Promise.all([first, second]);

  expect(order).toEqual([
    `test: waiting for the full run of process ${process.pid} in ${process.cwd()} to finish.\n`,
    "first ends",
    "second starts",
  ]);
});

test("a body that throws frees the lock and leaves no holder behind", async () => {
  const path = join(root, "throws");
  const failed = holdingGateLock(path, noWait, () => Promise.reject(new Error("no")));
  await expect(failed).rejects.toThrow("no");

  expect(await holdingGateLock(path, noWait, async () => "ran")).toBe("ran");
  expect(readdirSync(root).filter((name) => name.startsWith("throws."))).toEqual([]);
});
