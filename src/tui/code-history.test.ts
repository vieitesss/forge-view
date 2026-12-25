import { expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import type { HistoryCommit } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import { createCodeHistory, HISTORY_TITLE } from "./code-history.ts";
import { paneLog } from "./encode.ts";
import { palette } from "./palette.ts";
import type { RefreshPoller } from "./screen.ts";

const commitOf = (oid: string, headline: string, author: string | null, committedDate: string): HistoryCommit => ({
  oid,
  abbreviatedOid: oid.slice(0, 7),
  headline,
  author,
  committedDate,
  url: `https://github.com/acme/busy/commit/${oid}`,
  message: headline,
  pullRequest: null,
});

test("the History pane draws a cached page, moves its cursor with keys and marks its borders", () => {
  const clock = fakeClock();
  const store = openStore(":memory:", clock);
  store.track("acme/busy");
  const sha = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
  store.putCommitHistory("acme/busy", {
    sha,
    nextCursor: null,
    commits: [
      commitOf(sha, "First subject", "ada", "2026-11-30T22:00:00.000Z"),
      commitOf("c".repeat(40), "Second subject", null, "2026-11-30T23:00:00.000Z"),
      commitOf("d".repeat(40), "Third subject", "grace", "2026-11-30T23:54:00.000Z"),
    ],
  });
  const history = createCodeHistory({
    store,
    repo: "acme/busy",
    poller: {} as unknown as RefreshPoller,
    clock,
    redraw: () => {},
  });
  history.sync(sha);
  expect(HISTORY_TITLE.words).toBe("History");
  const app = createTestApp({
    columns: 60,
    rows: 5,
    view: (frame) => {
      history.draw(frame, { x: 0, y: 0, columns: 56, rows: 4 }, paneLog(), null, true);
    },
    keys: (key) => history.key(key),
  });
  app.settle();

  expect(app.screen().join("\n")).toContain("H History");
  expect(app.screen().join("\n")).toContain("a1b2c3d  First subject");
  expect(app.screen().join("\n")).toContain("2h ago");
  expect(app.cell(1, 1).bg).toBe(palette().focusBg);
  expect(app.screen()[2] ?? "").toContain("ghost");

  app.press("j");
  expect(app.cell(1, 1).bg).not.toBe(palette().focusBg);
  expect(app.cell(1, 2).bg).toBe(palette().focusBg);
  app.press("d");
  expect(app.cell(1, 2).bg).toBe(palette().focusBg);
  app.press("u");
  expect(app.cell(1, 1).bg).toBe(palette().focusBg);
  app.press("G");
  expect(app.cell(1, 2).bg).toBe(palette().focusBg);
  expect(history.top()).toBe(true);
  app.resize(60, 5);
  expect(app.cell(1, 1).bg).toBe(palette().focusBg);
  history.clear();
  app.resize(60, 5);
  expect(app.screen().join("\n")).toContain("loading…");
});
