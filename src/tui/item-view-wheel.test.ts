import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { bandOf, detail, FILES, holdsKeys, longBody, notes, scrollable, show, type Page } from "./item-view-testing.ts";

/** Where `words` first stands on the drawn frame. */
const spot = (page: Page, words: string): { x: number; y: number } => {
  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes(words));
  if (y < 0) throw new Error(`not drawn: ${words}`);
  return { x: lines[y]!.indexOf(words), y };
};

/** `times` wheel reports over `words`, or over the cell `at`. */
const wheel = (page: Page, at: string | { x: number; y: number }, direction: "up" | "down", times = 1): void => {
  const { x, y } = typeof at === "string" ? spot(page, at) : at;
  for (let i = 0; i < times; i++) page.app.wheel(x, y, direction);
};

test("the wheel over the Overview scrolls it 3 rows a report, whichever pane has the keys", () => {
  const page = scrollable();
  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);

  wheel(page, "Line 3 of", "down");

  expect(page.text()).not.toContain("Line 1 of");
  expect(page.screen().some((line) => line.includes("Line 3 of"))).toBe(true);
  expect(holdsKeys(page, "2 History")).toBe(true);
});

/** A PR with a long body and more History than its pane can hold, drawn once. */
const busy = (): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, comments: notes(30) }));
  page.screen();
  return page;
};

/** A cell two rows under the title of a pane, inside its border. */
const inside = (page: Page, title: string): { x: number; y: number } => {
  const { x, y } = spot(page, title);
  return { x: x + 2, y: y + 2 };
};

test("the wheel over the History moves its view and leaves the cursor, until a key moves it", () => {
  const page = busy();
  page.app.press("2");
  const banded = bandOf(page);
  page.app.press("1");
  const before = page.text();

  wheel(page, inside(page, "2 History"), "down", 8);

  expect(page.text()).not.toBe(before);
  page.app.press("2");
  expect(bandOf(page)).toBe("");
  page.app.press("j");
  expect(bandOf(page)).not.toBe("");
  expect(bandOf(page)).not.toBe(banded);
});

test("a cursor already at the first History entry comes back on `k`", () => {
  const page = busy();
  page.app.press("2");
  const banded = bandOf(page);

  wheel(page, inside(page, "2 History"), "down", 8);
  expect(bandOf(page)).toBe("");
  page.app.press("k");

  expect(bandOf(page)).toBe(banded);
});

test("the wheel stops at the History's first line and last page", () => {
  const page = busy();
  const at = inside(page, "2 History");
  const top = page.text();

  wheel(page, at, "up", 5);
  expect(page.text()).toBe(top);

  wheel(page, at, "down", 100);
  const bottom = page.text();
  wheel(page, at, "down");
  expect(page.text()).toBe(bottom);
  // No rows were stored past the end: one report back moves the view at once.
  wheel(page, at, "up");
  expect(page.text()).not.toBe(bottom);

  wheel(page, at, "up", 100);
  expect(page.text()).toBe(top);
});

test("a History the wheel moved stays there over a key in another pane and a refresh", () => {
  const page = busy();
  wheel(page, inside(page, "2 History"), "down", 4);
  /** The History pane's own rows: its borders carry counts, which a refresh changes. */
  const history = (): string[] => page.screen().filter((line) => line.startsWith(" │")).map((line) => line.slice(0, 30));
  const moved = history();

  page.app.press("j");
  expect(history()).toEqual(moved);

  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body: longBody() }), { files: FILES, comments: notes(31) }));
  expect(history()).toEqual(moved);
});

test("the wheel over a border, the footer or the page behind the help moves nothing", () => {
  const page = busy();
  const title = spot(page, "2 History");
  const before = page.text();

  wheel(page, title, "down");
  wheel(page, { x: title.x + 2, y: page.screen().length - 1 }, "down");
  expect(page.text()).toBe(before);

  page.app.press("?");
  wheel(page, { x: title.x + 2, y: title.y + 2 }, "down", 3);
  page.app.press("escape");
  expect(page.text()).toBe(before);
});
