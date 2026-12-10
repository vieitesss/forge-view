import { expect, test } from "bun:test";

import { messageFor, seamRule, timingRule } from "./lint.ts";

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

/** The seam rule's message for one line of a web module, or null when the line is allowed. */
const reachesTui = (line: string): string | null => seamRule.check(line);

test("a website module that imports from the TUI is pointed at the core", () => {
  expect(reachesTui('import { PIECE, inkFor } from "../tui/diff-ink.ts";')).toContain("src/diff.ts");
  expect(reachesTui('import { FOLD } from "../../tui/icons.ts";')).toContain("src/diff.ts");
  // The `from` of an import split over lines, a side-effect import, and a dynamic one.
  expect(reachesTui('} from "../tui/diff-view.ts";')).toContain("src/diff.ts");
  expect(reachesTui('import "../tui/palette.ts";')).toContain("src/diff.ts");
  expect(reachesTui('const view = await import("../tui/diff-view.ts");')).toContain("src/diff.ts");
});

test("the core and the module beside it are not the TUI", () => {
  expect(reachesTui('import { inkFor, type Ink } from "../diff-ink.ts";')).toBeNull();
  expect(reachesTui('import { rowsOf, startsOpen } from "../diff.ts";')).toBeNull();
  expect(reachesTui('import { tuiNotes } from "./tui-notes.ts";')).toBeNull();
  expect(reachesTui('const label = "see src/tui for the panel";')).toBeNull();
});

test("the seam rule reads the website, not the TUI", () => {
  expect(seamRule.files).toEqual(["src/web/**/*.ts"]);
});

test("the one lock hold a message cannot order is allowed, and only that line", () => {
  const store = "src/store/store.test.ts";
  const lock = 'setTimeout(() => { db.exec("COMMIT"); db.close(); }, 300);';

  expect(messageFor(timingRule, store, lock)).toBeNull();
  // Another timer in the same file, and the same timer in another file, are still violations.
  expect(messageFor(timingRule, store, "await new Promise((r) => setTimeout(r, 5));")).toContain("fake Clock");
  expect(messageFor(timingRule, "src/store/other.test.ts", lock)).toContain("fake Clock");
});
