import { expect, test } from "bun:test";

import { debounce, gracefulExit } from "./watch.ts";

test("a server that exited 0 was stopped from outside, so the watcher stops too", () => {
  expect(gracefulExit(0)).toBe(true);
});

test("a server that crashed keeps the watcher watching, and so does one killed by a signal", () => {
  expect(gracefulExit(1)).toBe(false);
  expect(gracefulExit(null)).toBe(false);
});

test("a test file changing never restarts the server", () => {
  const restarts: string[] = [];
  const offer = debounce((path) => restarts.push(path), 5);

  offer("src/web/server.test.ts");
  offer("src/web/client/reload.test.ts");

  expect(restarts).toEqual([]);
});

test("a burst of changes restarts once, named by the file it started with", async () => {
  const restarts: string[] = [];
  const offer = debounce((path) => restarts.push(path), 10);

  offer("src/a.ts");
  offer("src/b.ts");
  offer("src/c.ts");
  expect(restarts).toEqual([]); // nothing while the burst is still landing
  await Bun.sleep(40); // the debounce runs on a real timer, so the burst has to go quiet

  expect(restarts).toEqual(["src/a.ts"]);
});

test("a change after the restart is a restart of its own", async () => {
  const restarts: string[] = [];
  const offer = debounce((path) => restarts.push(path), 10);

  offer("src/a.ts");
  await Bun.sleep(40);
  offer("src/b.ts");
  await Bun.sleep(40);

  expect(restarts).toEqual(["src/a.ts", "src/b.ts"]);
});

test("a test file inside a burst neither restarts nor names it", async () => {
  const restarts: string[] = [];
  const offer = debounce((path) => restarts.push(path), 10);

  offer("src/a.ts");
  offer("src/a.test.ts");

  await Bun.sleep(40);
  expect(restarts).toEqual(["src/a.ts"]);
});
