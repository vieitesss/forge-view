import { expect, test } from "bun:test";

import { messageFor, timingRule } from "./lint.ts";

/** The timing rule's message for one line of a test file, or null when the line is allowed. */
const flagged = (line: string): string | null => timingRule.check(line);

test("a test that times its own work is pointed at the counters", () => {
  expect(flagged("const started = performance.now();")).toContain("measuredBreaks()");
  expect(flagged("const started = performance.now();")).toContain("probe count");
});

test("a test that sleeps is pointed at the event and the fake Clock, whatever it waits on", () => {
  expect(flagged("await Bun.sleep(1);")).toContain("fake Clock");
  expect(flagged("await new Promise((resolve) => setTimeout(resolve, 5));")).toContain("fake Clock");
  expect(flagged("setTimeout(() => { db.exec(\"COMMIT\"); }, 300);")).toContain("fake Clock");
  // A delay the line does not spell out could be any delay, so it is not read as no wait.
  expect(flagged("await new Promise((resolve) => setTimeout(resolve, DELAY_MS));")).toContain("fake Clock");
});

test("a yield is not a sleep, and a timer a test never schedules is no violation", () => {
  expect(flagged("await new Promise((resolve) => setTimeout(resolve, 0));")).toBeNull();
  expect(flagged("setTimeout(() => redraw(), 0);")).toBeNull();
  expect(flagged("const timer = spyOn(globalThis, \"setTimeout\");")).toBeNull();
  expect(flagged("const clock = fakeClock();")).toBeNull();
});

test("the rule reads the test files, not the code they drive", () => {
  expect(timingRule.files).toEqual(["src/**/*.test.ts", "scripts/**/*.test.ts"]);
});

test("the one lock hold a message cannot order is allowed, and only that line", () => {
  const store = "src/store/store.test.ts";
  const lock = 'setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);';

  expect(messageFor(timingRule, store, lock)).toBeNull();
  // Another timer in the same file, and the same timer in another file, are still violations.
  expect(messageFor(timingRule, store, "await new Promise((r) => setTimeout(r, 5));")).toContain("fake Clock");
  expect(messageFor(timingRule, "src/store/other.test.ts", lock)).toContain("fake Clock");
});
