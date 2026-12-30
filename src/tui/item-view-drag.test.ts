import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { pullRequestSubject } from "../repo-id.ts";
import { commit, HEAD } from "./history-testing.ts";
import { changed, detail, show, type Page } from "./item-view-testing.ts";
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
