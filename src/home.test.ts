import { expect, test } from "bun:test";

import { ago } from "./home.ts";

/** The moment each row counts back from, so the only thing a row changes is its age. */
const NOW = Date.UTC(2026, 0, 15, 12, 0, 0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A moment `ms` before `NOW`, as GitHub writes it: an age of a negative `ms` is in the future. */
const before = (ms: number): string => new Date(NOW - ms).toISOString();

test("an age floors to the unit it shows, and a minute's worth of it is just now", () => {
  // What each age reads across the whole app: `[ms before now, words]`.
  const table: ReadonlyArray<readonly [number, string]> = [
    [0, "just now"],
    [59.9 * SECOND, "just now"],
    [60 * SECOND, "1m ago"],
    [89 * SECOND, "1m ago"],
    [90 * SECOND, "1m ago"],
    [HOUR, "1h ago"],
    [DAY, "1d ago"],
    [45 * DAY, "45d ago"],
    [61 * DAY, "2mo ago"],
  ];

  for (const [ms, words] of table) expect([ms, ago(before(ms), NOW)]).toEqual([ms, words]);
});

test("a moment in the future is just now, and nothing it shows is negative", () => {
  expect(ago(before(-10 * MINUTE), NOW)).toBe("just now");
});

test("a moment handed over as a Date or as epoch ms skips the trip through ISO text", () => {
  expect(ago(NOW - 2 * HOUR, NOW)).toBe("2h ago");
  expect(ago(new Date(NOW - 2 * HOUR), NOW)).toBe("2h ago");
});

test("a time that cannot be read, or a now that is not a number, says nothing", () => {
  expect(ago("not a date", NOW)).toBe("");
  expect(ago(new Date(Number.NaN), NOW)).toBe("");
  expect(ago(before(MINUTE), Number.NaN)).toBe("");
});

test("the corner counts in seconds up to a minute, so a reload shows as it lands", () => {
  expect(ago(before(0.4 * SECOND), NOW, { seconds: true })).toBe("just now");
  expect(ago(before(40 * SECOND), NOW, { seconds: true })).toBe("40s ago");
  expect(ago(before(59.9 * SECOND), NOW, { seconds: true })).toBe("59s ago");
  expect(ago(before(89 * SECOND), NOW, { seconds: true })).toBe("1m ago");
});
