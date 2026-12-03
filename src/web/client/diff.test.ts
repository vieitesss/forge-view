import { afterEach, expect, test } from "bun:test";

import { MARK, pairRows, parsePatch, splitHtml, type Row } from "../diff.ts";
import { rowsFrom, syncSplitViews } from "./diff.ts";

const globals = globalThis as unknown as Record<string, unknown>;

afterEach(() => {
  delete globals["document"];
});

/** A patch with a hunk, context, one removal against three additions, and the trailing note. */
const patch = ["@@ -10,2 +10,4 @@", " ctx", "-gone", "+one", "+two", "+three", "\\ No newline at end of file"].join("\n");

/** The split table the server sent for that patch on main, before the browser built it. */
const SPLIT = `<table class="diff diff-split"><tr class="hunk"><td class="ln"></td><td class="tx hunk" colspan="3">@@ -10,2 +10,4 @@</td></tr><tr><td class="ln">10</td><td class="tx ctx">ctx</td><td class="ln">10</td><td class="tx ctx">ctx</td></tr><tr><td class="ln">11</td><td class="tx del">gone</td><td class="ln">11</td><td class="tx add">one</td></tr><tr><td class="ln"></td><td class="tx gap"></td><td class="ln">12</td><td class="tx add">two</td></tr><tr><td class="ln"></td><td class="tx gap"></td><td class="ln">13</td><td class="tx add">three</td></tr><tr class="note"><td class="ln"></td><td class="tx note" colspan="3">\\ No newline at end of file</td></tr></table>`;

const text = (value: string) => ({ textContent: value });

/** One `.dl` as the server renders it: kind as a class, the numbers as `.ln`, the text as `.tx`. */
const line = (row: Row) => ({
  classList: { contains: (name: string) => name === row.kind },
  querySelectorAll: () => [text(row.old === null ? "" : String(row.old)), text(row.new === null ? "" : String(row.new))],
  querySelector: () => text(`${MARK[row.kind]}${row.text}`),
});

/** One file's `.diff-stacked`, recording what the browser inserts after it. */
const stacked = (rows: Row[]) => {
  const built: { where: string; markup: string }[] = [];
  const element = {
    built,
    nextElementSibling: null as { classList: { contains(name: string): boolean } } | null,
    querySelectorAll: () => rows.map(line),
    insertAdjacentHTML(where: string, markup: string) {
      built.push({ where, markup });
      element.nextElementSibling = { classList: { contains: (name: string) => name === "diff-split" } };
    },
  };
  return element;
};

/** One Stacked / Split button, recording the pressed state it is given. */
const button = (view: string) => {
  const it = {
    view,
    pressed: "",
    getAttribute: (name: string) => (name === "data-diff-view" ? it.view : null),
    setAttribute: (name: string, value: string) => {
      if (name === "aria-pressed") it.pressed = value;
    },
  };
  return it;
};

/** A page whose `<html>` names `view`, whose expanded files each hold one stacked rendering, and
 * whose Diff panel carries the two view buttons. */
const page = (view: string | null, files: ReturnType<typeof stacked>[], buttons = [button("stacked"), button("split")]) => {
  globals["document"] = {
    documentElement: { dataset: view ? { diffView: view } : {} },
    querySelectorAll: (selector: string) => {
      if (selector === "[data-diff-view]") return buttons;
      return selector === "details.file[open]" ? files.map((element) => ({ querySelector: () => element })) : [];
    },
  };
  return { buttons };
};

test("the rows read off the stacked lines rebuild the split table the server used to send", () => {
  const rebuilt = splitHtml(pairRows(rowsFrom(stacked(parsePatch(patch)) as unknown as Element)));
  expect(String(rebuilt)).toBe(SPLIT);
});

test("the stacked view builds no split table", () => {
  const file = stacked(parsePatch(patch));
  page(null, [file]);

  syncSplitViews();

  expect(file.built).toEqual([]);
});

test("the split view builds each expanded file's table, once", () => {
  const file = stacked(parsePatch(patch));
  page("split", [file]);

  syncSplitViews();
  syncSplitViews();

  expect(file.built).toEqual([{ where: "afterend", markup: SPLIT }]);
});

test("the switch says which view is on, on the page's own state", () => {
  const split = page("split", []);
  syncSplitViews();
  expect(split.buttons.map((it) => it.pressed)).toEqual(["false", "true"]);

  const stacked = page(null, []);
  syncSplitViews();
  expect(stacked.buttons.map((it) => it.pressed)).toEqual(["true", "false"]);
});
