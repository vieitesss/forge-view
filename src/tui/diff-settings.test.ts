// The Diff's remembered choices on a page under another: `F`, `s` and `w` pressed on the page above
// show on the one below when it comes back, as if they had been pressed on it.

import { expect, test } from "bun:test";

import { fullPR } from "../fixtures.ts";
import { commit, HEAD } from "./history-testing.ts";
import { changed, context, detail, link, LONG, show, type Page } from "./item-view-testing.ts";

/** A first file longer than the pane whose lines pair up in Split and wrap when asked, so both
 * choices move every row under them. */
const FILES = [
  changed("src/claims.ts", ["@@ -1,60 +1,60 @@", ...Array.from({ length: 30 }, (_, i) => ` same ${i}\n-old ${i}\n+new ${i} ${LONG}`)].join("\n")),
  changed("src/other.ts", context(30)),
];

/** The first PR's page after `keys`: #7, whose Links open #8 over it. */
const under = (columns: number, keys: string[]): Page => {
  const page = show({ columns, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { links: [link(8, "closing")] }), { files: FILES, commits: [commit(HEAD)] }));
  page.store.putItem("acme/busy", 8, detail(fullPR("acme/busy", 8), { files: FILES, commits: [commit(HEAD)] }));
  page.text();
  for (const key of keys) page.app.press(key);
  page.text();
  return page;
};

/** Presses `key` on the Diff of #8, opened over `page`, and leaves #8 on top. */
const pressAbove = (page: Page, key: string): void => {
  for (const each of ["L", "enter", "3", key]) page.app.press(each);
  expect(page.screen()[0]).toContain("#8");
};

test("a page whose files changed while it was under another is built again with the choice made above it", () => {
  const page = under(160, ["3"]);
  pressAbove(page, "w");
  const files = [changed("src/new.ts", `@@ -1,1 +1,1 @@\n+${LONG} ${LONG}`)];
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));
  page.app.press("q");
  expect(page.text()).toContain("new.ts");
  expect(page.text()).toContain("↳");
});
