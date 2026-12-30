import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { pullRequestSubject } from "../repo-id.ts";
import { commit, HEAD } from "./history-testing.ts";
import { changed, context, detail, LONG, show, type Page } from "./item-view-testing.ts";
import { drag, move, release, selected, spot } from "./mouse-testing.ts";

const PATCH = "@@ -1,5 +1,5 @@\n alpha\n bravo\n charlie\n delta\n echo";

/** A PR whose one file has `patch`, on its Diff. */
const diffing = (patch = PATCH): Page => {
  const page = show({ rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [changed("a.ts", patch)], commits: [commit(HEAD)] }));
  page.screen();
  page.app.press("3");
  page.screen();
  return page;
};

test("a drag down selects the lines from the pressed one to the pointer's, and keeps them on release", () => {
  const page = diffing();

  drag(page, "bravo", "delta");

  expect(selected(page)).toEqual(["bravo", "charlie", "delta"]);
  page.app.press("k");
  expect(selected(page)).toEqual(["bravo", "charlie"]);
});

test("a drag up selects from the pressed line back to the pointer's", () => {
  const page = diffing();

  drag(page, "delta", "bravo");

  expect(selected(page)).toEqual(["bravo", "charlie", "delta"]);
  page.app.press("j");
  expect(selected(page)).toEqual(["charlie", "delta"]);
});

test("the Selection follows the pointer while the button is down", () => {
  const page = diffing();
  const from = spot(page, "bravo");
  move(page, "press", from);

  move(page, "drag", spot(page, "echo"));
  expect(selected(page)).toEqual(["bravo", "charlie", "delta", "echo"]);
  move(page, "drag", spot(page, "charlie"));
  expect(selected(page)).toEqual(["bravo", "charlie"]);
});

test("a drag back to the first line is a click and leaves no Selection", () => {
  const page = diffing();

  drag(page, "bravo", "delta", "bravo");

  expect(selected(page)).toEqual([]);
});

test("a drag that passes back over the first line goes on to select", () => {
  const page = diffing();

  drag(page, "bravo", "delta", "bravo", "echo");

  expect(selected(page)).toEqual(["bravo", "charlie", "delta", "echo"]);
});

test("a release with no drag report still takes the line it was let go on", () => {
  const page = diffing();
  move(page, "press", spot(page, "bravo"));

  release(page, spot(page, "charlie"));

  expect(selected(page)).toEqual(["bravo", "charlie"]);
});

test("`c` after a drag writes a Note on the selected lines", () => {
  const page = diffing();
  drag(page, "bravo", "delta");

  page.app.press("c");
  expect(page.text()).toContain("Note on a.ts lines 2–4");
  page.app.type("These three");
  page.app.press("ctrl+s");
  page.screen();

  expect(page.store.notesOn(pullRequestSubject("acme/busy", 7))[0]?.location).toMatchObject({ firstLine: 2, lastLine: 4, lines: ["bravo", "charlie", "delta"] });
});

test("`esc` drops a dragged Selection", () => {
  const page = diffing();
  drag(page, "bravo", "delta");

  page.app.press("escape");

  expect(selected(page)).toEqual([]);
  expect(page.text()).toContain("alpha");
});

test("a drag from a header selects nothing", () => {
  const page = diffing();

  for (const from of ["@@ -1,5", "▾ a.ts"]) {
    drag(page, from, "charlie");
    expect(selected(page)).toEqual([]);
  }
});

test("a press that starts a new click ends the dragged Selection", () => {
  const page = diffing();
  drag(page, "bravo", "delta");

  move(page, "press", spot(page, "echo"));
  release(page, spot(page, "echo"));

  expect(selected(page)).toEqual([]);
});

test("after a drag that selected lines, a click on the pressed line only picks it", () => {
  const page = diffing();
  drag(page, "bravo", "delta");

  move(page, "press", spot(page, "bravo"));
  release(page, spot(page, "bravo"));
  page.app.press("V");
  page.app.press("j");

  expect(selected(page)).toEqual(["bravo", "charlie"]);
});

test("a drag in the split view selects the lines it crosses", () => {
  const page = diffing();
  page.app.press("s");

  drag(page, "bravo", "delta");

  expect(selected(page)).toEqual([expect.stringContaining("bravo"), expect.stringContaining("charlie"), expect.stringContaining("delta")]);
});

const HUNKS = "@@ -1,3 +1,3 @@\n alpha\n bravo\n charlie\n@@ -20,3 +20,3 @@\n delta\n echo\n foxtrot";

test("a drag past a hunk's last line stops there", () => {
  const page = diffing(HUNKS);

  drag(page, "bravo", "echo");

  expect(selected(page)).toEqual(["bravo", "charlie"]);
});

test("a drag past a hunk's first line stops there", () => {
  const page = diffing(HUNKS);

  drag(page, "echo", "bravo");

  expect(selected(page)).toEqual(["delta", "echo"]);
});

/** The lines `from` to `to` of `context`. */
const lines = (from: number, to: number): string[] => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

/** The first and last numbers of `context`'s lines in view. */
const inView = (page: Page): [number, number] => {
  const drawn = page.screen().flatMap((row) => [...row.matchAll(/line (\d+)/gu)].map((match) => Number(match[1])));
  return [Math.min(...drawn), Math.max(...drawn)];
};

test("with the pointer above, below or beside the pane, the end is the nearest line in view", () => {
  const page = diffing(context(60));
  const top = spot(page, "line 5");
  page.app.wheel(top.x, top.y, "down");
  page.app.wheel(top.x, top.y, "down");
  const [first, last] = inView(page);
  const from = spot(page, `line ${first + 5}`);
  move(page, "press", from);

  move(page, "drag", { x: from.x, y: 29 });
  expect(selected(page)).toEqual(lines(first + 5, last));
  move(page, "drag", { x: from.x, y: 0 });
  expect(selected(page)).toEqual(lines(first, first + 5));
  move(page, "drag", { x: 2, y: from.y + 2 });
  expect(selected(page)).toEqual(lines(first + 5, first + 7));
  expect(inView(page)).toEqual([first, last]);
});

test("a press moved within its line's wrapped rows selects nothing, and a drag over them takes whole lines", () => {
  const page = diffing(`@@ -1,2 +1,2 @@\n ${LONG}\n omega`);
  page.app.press("w");
  const first = spot(page, "word0 ");
  const second = spot(page, "word19");
  expect(second.y).toBeGreaterThan(first.y);

  drag(page, first, second);
  expect(selected(page)).toEqual([]);

  drag(page, second, "omega");
  expect(selected(page)).toEqual([expect.stringContaining("word0 "), expect.stringContaining("word19"), "omega"]);
});

/** A PR with a Note under `bravo`, written through the page. */
const noted = (): Page => {
  const page = diffing();
  drag(page, "alpha", "bravo");
  page.app.press("c");
  page.app.type("Why twice?");
  page.app.press("ctrl+s");
  page.screen();
  return page;
};

test("over a Note box the end stays at the nearest code line towards the start", () => {
  const page = noted();

  drag(page, "alpha", "Why twice?");
  expect(selected(page)).toEqual(["alpha", "bravo"]);

  drag(page, "delta", "Why twice?");
  expect(selected(page)).toEqual(["charlie", "delta"]);
});

test("a drag from a Note box selects nothing", () => {
  const page = noted();

  drag(page, "Why twice?", "delta");

  expect(selected(page)).toEqual([]);
});

test("a drag onto a line the pane cuts selects it without moving the view", () => {
  const page = diffing(`@@ -1,30 +1,31 @@\n+${LONG}\n${context(30).split("\n").slice(1).join("\n")}`);
  page.app.press("w");
  const at = spot(page, "line 5");
  page.app.wheel(at.x, at.y, "down");
  const from = spot(page, "line 2");

  drag(page, from, "word19");

  expect(selected(page)).toEqual([expect.stringContaining("word19"), "line 1", "line 2"]);
  expect(page.text()).not.toContain("word0 ");
});

test("a key in the middle of a drag ends it and does its own job", () => {
  const page = diffing();
  move(page, "press", spot(page, "bravo"));
  move(page, "drag", spot(page, "charlie"));

  page.app.press("j");
  move(page, "drag", spot(page, "echo"));
  release(page, spot(page, "echo"));

  expect(selected(page)).toEqual(["bravo", "charlie", "delta"]);
});

test("a wheel report in the middle of a drag scrolls and keeps the Selection and its start", () => {
  const page = diffing(context(60));
  const from = spot(page, "line 8");
  move(page, "press", from);
  move(page, "drag", spot(page, "line 10"));

  page.app.wheel(from.x, from.y, "down");

  expect(spot(page, "line 8").y).toBeLessThan(from.y);
  expect(selected(page)).toEqual(lines(8, 10));
  move(page, "drag", spot(page, "line 12"));
  expect(selected(page)).toEqual(lines(8, 12));
});

test("a refresh that ends the Selection ends the drag", () => {
  const page = diffing();
  move(page, "press", spot(page, "bravo"));
  move(page, "drag", spot(page, "charlie"));

  const files = [changed("a.ts", PATCH.replace("bravo", "BRAVO"))];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));
  page.screen();
  move(page, "drag", spot(page, "delta"));

  expect(selected(page)).toEqual([]);
});

test("a refresh that moves the lines before the pointer leaves the pressed one ends the drag", () => {
  const page = diffing();
  move(page, "press", spot(page, "bravo"));

  // The same line words now stand where `bravo` was pressed, one file up.
  const files = [changed("0.ts", PATCH), changed("a.ts", PATCH)];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));
  page.screen();
  move(page, "drag", spot(page, "delta"));

  expect(selected(page)).toEqual([]);
});

test("a drag that starts in another pane, on the divider or with another button selects nothing", () => {
  const page = diffing();
  const divider = { x: spot(page, "┏").x - 1, y: spot(page, "charlie").y };

  for (const from of [spot(page, "Fix the thing"), divider]) {
    drag(page, from, "delta");
    expect(selected(page)).toEqual([]);
  }
  const { x, y } = spot(page, "bravo");
  page.app.input(`\x1b[<2;${x + 1};${y + 1}M\x1b[<34;${x + 1};${y + 3}M\x1b[<2;${x + 1};${y + 3}m`);
  expect(selected(page)).toEqual([]);
});

test("a drag whose release never came does not go on from a press elsewhere", () => {
  const page = diffing();
  move(page, "press", spot(page, "bravo"));

  move(page, "press", spot(page, "Fix the thing"));
  move(page, "drag", spot(page, "delta"));

  expect(selected(page)).toEqual([]);
});

test("the `?` help names the drag beside `V` while the page has the mouse", () => {
  const page = show({ rows: 80 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [changed("a.ts", PATCH)], commits: [commit(HEAD)] }));
  page.screen();
  page.app.press("3");
  page.app.press("?");
  const lines = page.screen();
  const at = spot(page, "select the cursor's");
  expect(lines[at.y + 1]?.slice(at.x)).toStartWith("select lines");
});
