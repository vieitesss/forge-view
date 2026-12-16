import { expect, test } from "bun:test";

import { issue, pr } from "./fixtures.ts";
import { ago, homeEntries, homeSection, type HomeSection } from "./home.ts";
import type { LocalBranch } from "./local/index.ts";
import { openStore } from "./store/index.ts";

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

const localBranch = (branch: string, extra: Partial<LocalBranch> = {}): LocalBranch => ({
  repository: "acme/busy",
  branch,
  worktreePath: `/tmp/${branch}`,
  worktreeFolder: branch,
  head: "a".repeat(40),
  baseSha: "b".repeat(40),
  lastPushed: "c".repeat(40),
  lastPushedFallback: false,
  prHeadMissing: false,
  unpushedCount: 1,
  dirty: false,
  prNumber: null,
  prunable: false,
  ...extra,
});

test("a section's entries put each Local branch under its PR, then the rest before the Pinned Issues", () => {
  const section: HomeSection = {
    repo: "acme/busy",
    name: "Acme/Busy",
    url: "https://github.com/acme/busy",
    inFlight: [pr("acme/busy", 7), pr("acme/busy", 8)],
    localBranches: [localBranch("loose"), localBranch("matched", { prNumber: 7 })],
    pins: [issue("acme/busy", 12)],
    error: null,
    localError: null,
  };

  const entries = homeEntries(section).map((entry) =>
    entry.kind === "pr" ? `pr#${entry.pr.number}` : entry.kind === "local" ? `local:${entry.branch.branch}` : `pin#${entry.item.number}`,
  );
  expect(entries).toEqual(["pr#7", "local:matched", "pr#8", "local:loose", "pin#12"]);
});

test("homeSection holds Local branches and clone errors, and is null only when it holds nothing", () => {
  const store = openStore(":memory:");
  store.track("acme/busy");
  const branch = localBranch("feature");

  expect(homeSection(store, "acme/busy", null, null)).toBeNull();
  expect(homeSection(store, "acme/busy", null, null, { branches: [branch], lastError: null })?.localBranches).toEqual([branch]);
  expect(homeSection(store, "acme/busy", null, null, { branches: [], lastError: "no git" })?.localError).toBe("no git");
  store.close();
});
