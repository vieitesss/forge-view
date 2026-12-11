// The stamp text is part of the page: the same instant must read the same on every machine, so the
// ICU build never gets to choose the words between the date and the time.
import { expect, test } from "bun:test";
import { dayOf, stampOf } from "./stamp.ts";

test("a stamp is the day and the 24-hour time in UTC, joined by a fixed word", () => {
  expect(stampOf("2026-05-02T23:30:00Z")).toBe("May 2, 2026 at 23:30");
  expect(stampOf("2026-05-02T00:05:00Z")).toBe("May 2, 2026 at 00:05");
});

test("a day stamp is the date alone, in UTC", () => {
  // 01:00 UTC on May 1 is still April 30 west of Greenwich.
  expect(dayOf("2026-05-01T01:00:00Z")).toBe("May 1, 2026");
  expect(dayOf("2026-05-02T23:30:00Z")).toBe("May 2, 2026");
});

test("a timestamp Intl cannot read leaves its slot empty", () => {
  expect(stampOf("")).toBe("");
  expect(dayOf("not a date")).toBe("");
});
