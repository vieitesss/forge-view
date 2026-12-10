import { expect, test } from "bun:test";

import { debounce, gracefulExit } from "./watch.ts";

test("a server that exited 0 was stopped from outside, so the watcher stops too", () => {
  expect(gracefulExit(0)).toBe(true);
});

test("a server that crashed keeps the watcher watching, and so does one killed by a signal", () => {
  expect(gracefulExit(1)).toBe(false);
  expect(gracefulExit(null)).toBe(false);
});

/** A timer the test runs by hand: it holds the callback the debounce last scheduled, and only the
 * test's `run` lets a burst go quiet. */
const handTimer = () => {
  let pending: (() => void) | undefined;
  const delays: number[] = [];
  return {
    timer: (run: () => void, ms: number): (() => void) => {
      pending = run;
      delays.push(ms);
      return () => {
        pending = undefined;
      };
    },
    run: (): void => {
      const scheduled = pending;
      pending = undefined;
      scheduled?.();
    },
    delays,
  };
};

test("a test file changing never restarts the server", () => {
  const restarts: string[] = [];
  const hand = handTimer();
  const offer = debounce((path) => restarts.push(path), 5, hand.timer);

  offer("src/web/server.test.ts");
  offer("src/web/client/reload.test.ts");

  expect(restarts).toEqual([]);
  expect(hand.delays).toEqual([]);
});

test("a burst of changes restarts once, named by the file it started with", () => {
  const restarts: string[] = [];
  const hand = handTimer();
  const offer = debounce((path) => restarts.push(path), 10, hand.timer);

  offer("src/a.ts");
  offer("src/b.ts");
  offer("src/c.ts");
  expect(restarts).toEqual([]); // nothing while the burst is still landing
  hand.run(); // the burst has gone quiet: one restart, for all three

  expect(restarts).toEqual(["src/a.ts"]);
  // Every change reset the one timer the burst shares.
  expect(hand.delays).toEqual([10, 10, 10]);
});

test("a change after the restart is a restart of its own", () => {
  const restarts: string[] = [];
  const hand = handTimer();
  const offer = debounce((path) => restarts.push(path), 10, hand.timer);

  offer("src/a.ts");
  hand.run();
  offer("src/b.ts");
  hand.run();

  expect(restarts).toEqual(["src/a.ts", "src/b.ts"]);
});

test("a test file inside a burst neither restarts nor names it", () => {
  const restarts: string[] = [];
  const hand = handTimer();
  const offer = debounce((path) => restarts.push(path), 10, hand.timer);

  offer("src/a.ts");
  offer("src/a.test.ts");

  hand.run();
  expect(restarts).toEqual(["src/a.ts"]);
});
