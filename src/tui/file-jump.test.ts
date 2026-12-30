import { expect, test } from "bun:test";

import { fullIssue, fullPR } from "../fixtures.ts";
import { commit, HEAD } from "./history-testing.ts";
import { changed, context, detail, show, type Page } from "./item-view-testing.ts";
import { palette } from "./palette.ts";

/** In the order the tree draws them: folders first, each by name. */
const PATHS = ["docs/guide.md", "src/app/alpha.ts", "src/app/beta.ts", "src/lib/alto.ts", "readme.md"];

const put = (page: Page, paths: readonly string[] = PATHS): void => {
  page.store.track("acme/busy");
  const files = paths.map((path) => changed(path, context(2)));
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files, commits: [commit(HEAD)] }));
  page.text();
};

const jumpPage = (columns = 120): Page => {
  const page = show({ columns });
  put(page);
  return page;
};

/** The Files pane's rows as drawn, `>` before the one the cursor bands. */
const files = (page: Page): string[] => {
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("4 Files"));
  const left = lines[top]!.search(/[┌┏]/u);
  const width = lines[top]!.slice(left + 1).search(/[┐┓]/u);
  const rows: string[] = [];
  // The row under the title is the Diff's counts; the rows of the tree follow it.
  for (let y = top + 2; y < lines.length && !/[└┗]/u.test(lines[y]![left] ?? ""); y += 1) {
    const words = lines[y]!.slice(left + 1, left + 1 + width).replace(/\s*\+\d.*$/u, "").trimEnd();
    if (words !== "") rows.push(`${page.app.cell(left + 1, y).bg === palette().focusBg ? ">" : " "}${words}`);
  }
  return rows;
};

const cursorOn = (page: Page): string => files(page).find((row) => row.startsWith(">"))?.slice(1).trim() ?? "";

const footer = (page: Page): string => page.screen().at(-1)!.trim();

test("; puts the keys on Files and typing moves the cursor to the first file whose name starts so", () => {
  const page = jumpPage();
  page.app.press(";");
  page.app.type("AL");
  expect(cursorOn(page)).toBe("alpha.ts");
  expect(footer(page)).toStartWith("Jump: AL · 1 of 2");
  // A name's start, never a folder's or the middle of a name.
  page.app.press("backspace");
  page.app.press("backspace");
  page.app.type("ta");
  expect(footer(page)).toStartWith("Jump: ta · no match");
});

test("esc puts back the focus and the cursor, and hides Files again if ; showed it", () => {
  const page = jumpPage();
  page.app.press("4");
  page.app.press("j");
  page.app.press("1");
  page.app.press("F");
  const before = page.text();
  page.app.press(";");
  page.app.type("be");
  expect(cursorOn(page)).toBe("beta.ts");
  page.app.press("escape");
  expect(page.text()).toBe(before);
});

test("; does nothing on an Issue", () => {
  const page = show({ number: 9 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 9, detail(fullIssue("acme/busy", 9)));
  const before = page.text();
  page.app.press(";");
  expect(page.text()).toBe(before);
});
