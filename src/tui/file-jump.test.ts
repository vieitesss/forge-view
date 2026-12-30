import { afterEach, expect, test } from "bun:test";

import { fullIssue, fullPR } from "../fixtures.ts";
import { DIFF_TREE_SETTING } from "./diff-view.ts";
import { move, release } from "./mouse-testing.ts";
import { commit, HEAD } from "./history-testing.ts";
import { changed, context, detail, holdsKeys, manyFiles, show, type Page } from "./item-view-testing.ts";
import { DARK, LIGHT, palette, usePalette } from "./palette.ts";
import { PRINTABLE } from "./printable.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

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

/** Closes the folder `downs` rows from the tree's top, one after another. */
const fold = (page: Page, ...downs: number[]): void => {
  page.app.press("4");
  for (const down of downs) {
    page.app.press("g");
    page.app.press("g");
    for (let i = 0; i < down; i += 1) page.app.press("j");
    page.app.press("space");
  }
  page.app.press("g");
  page.app.press("g");
  page.text();
};

test("; puts the keys on Files and typing moves the cursor to the first file whose name holds it", () => {
  const page = jumpPage();
  page.app.press(";");
  page.app.type("AL");
  expect(cursorOn(page)).toBe("alpha.ts");
  expect(footer(page)).toStartWith("Jump: AL · 1 of 2");
  // The middle of a name, whatever the case.
  page.app.press("backspace");
  page.app.press("backspace");
  page.app.type("Ta");
  expect(cursorOn(page)).toBe("beta.ts");
  expect(footer(page)).toStartWith("Jump: Ta · 1 of 1");
  // Never a folder's name, its own or a path's.
  page.app.press("backspace");
  page.app.press("backspace");
  page.app.type("app");
  expect(footer(page)).toStartWith("Jump: app · no match");
});

test("names that start with the text come first, then the rest, each in the tree's order", () => {
  const page = show({ columns: 120 });
  // As drawn: `a/xfoo.ts`, `b/foo.ts`, `c/yfoo.ts`, `foo.md`.
  put(page, ["a/xfoo.ts", "b/foo.ts", "c/yfoo.ts", "foo.md"]);
  page.app.press(";");
  page.app.type("foo");
  const seen = (): string => `${cursorOn(page)} · ${footer(page).split(" · ")[1]}`;
  expect(seen()).toBe("foo.ts · 1 of 4");
  for (const next of ["foo.md · 2 of 4", "xfoo.ts · 3 of 4", "yfoo.ts · 4 of 4", "foo.ts · 1 of 4"]) {
    page.app.press("ctrl+n");
    expect(seen()).toBe(next);
  }
  page.app.press("ctrl+p");
  expect(seen()).toBe("yfoo.ts · 4 of 4");
  // Typing on goes back to the first match of the new text.
  page.app.type(".");
  expect(seen()).toBe("foo.ts · 1 of 4");
});

test("only the closed folders that hold the match open, and close again when the jump leaves them", () => {
  const page = jumpPage();
  // `src/app/`, `src/lib/` and then `src/`, so all three are closed.
  fold(page, 3, 4, 2);
  const closed = files(page).map((row) => row.slice(1));
  page.app.press(";");
  page.app.type("be");
  expect(cursorOn(page)).toBe("beta.ts");
  expect(files(page).join("\n")).toContain("▸ lib/");
  page.app.press("backspace");
  page.app.press("backspace");
  expect(files(page).map((row) => row.slice(1))).toEqual(closed);
  expect(cursorOn(page)).toContain("docs/");
  page.app.type("alt");
  expect(cursorOn(page)).toBe("alto.ts");
  expect(files(page).join("\n")).toContain("▸ app/");
  // With no match the cursor and the folders stay.
  page.app.type("z");
  expect(cursorOn(page)).toBe("alto.ts");
  page.app.press("escape");
  expect(files(page).map((row) => row.slice(1))).toEqual(closed);
});

test("esc puts back the focus, the cursor and the folders, and hides Files again if ; showed it", () => {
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

test("ctrl-n and ↓ go to the next match, ctrl-p and ↑ to the previous one, round the ends", () => {
  const page = jumpPage();
  page.app.press(";");
  page.app.type("al");
  for (const [key, name, at] of [["ctrl+n", "alto.ts", 2], ["down", "alpha.ts", 1], ["up", "alto.ts", 2], ["ctrl+p", "alpha.ts", 1]] as const) {
    page.app.press(key);
    expect(cursorOn(page)).toBe(name);
    expect(footer(page)).toStartWith(`Jump: al · ${at} of 2`);
  }
});

test("enter ends the jump and does what enter does on the match in Files", () => {
  const page = jumpPage();
  page.app.press(";");
  page.app.type("zz");
  const before = page.text();
  page.app.press("enter");
  expect(page.text()).toBe(before);
  for (let i = 0; i < 2; i += 1) page.app.press("backspace");
  page.app.type("be");
  page.app.press("enter");
  expect(footer(page)).not.toContain("Jump:");
  // The Diff at that file, with the keys on it.
  expect(holdsKeys(page, "3 Diff")).toBe(true);
  expect(page.text()).toContain("▾ src/app/beta.ts");
  expect(cursorOn(page)).toBe("");
});

test("the jump holds every printable key, and no other key or the mouse reaches the page", () => {
  const page = jumpPage(200);
  page.app.press(";");
  page.app.type(PRINTABLE);
  expect(footer(page)).toContain(PRINTABLE.trim());
  const before = page.text();
  for (const key of ["tab", "left", "right", "home", "ctrl+d", "ctrl+t", "alt+f", "ctrl+o"]) page.app.press(key);
  move(page, "press", { x: 60, y: 10 });
  release(page, { x: 60, y: 10 });
  expect(page.text()).toBe(before);
  expect(page.mouse.at(-1)).toBe(false);
  page.app.press("escape");
  expect(page.mouse.at(-1)).toBe(true);
});

test("a paste types its text as Search's query takes one, and a line break in it is never enter", () => {
  const page = jumpPage();
  page.app.press(";");
  // Framed as a paste by the terminal, then the same bytes arriving unframed.
  page.app.input("\x1b[200~be\r\nta\tx\x1b[201~");
  expect(footer(page)).toStartWith("Jump: be ta x · no match");
  page.app.press("escape");
  page.app.press(";");
  page.app.input("be\r");
  expect(footer(page)).toStartWith("Jump: be  · no match");
});

test("ctrl-c stays the app's while the jump is open", () => {
  const page = jumpPage();
  page.app.press(";");
  page.app.press("ctrl+c");
  expect(page.quits).toEqual([true]);
});

test("the footer gives up its keys, then the start of the text, and keeps the count", () => {
  const typed = (columns: number, text: string): string => {
    const page = jumpPage(columns);
    page.app.press(";");
    page.app.type(text);
    return footer(page);
  };
  expect(typed(50, "al")).toBe("Jump: al · 1 of 2 · enter open · esc cancel");
  expect(typed(30, "al")).toBe("Jump: al · 1 of 2 · esc cancel");
  expect(typed(20, "al")).toBe("Jump: al · 1 of 2");
  expect(typed(30, "abcdefghijklmnopqrstuvwxyz")).toBe("Jump: …opqrstuvwxyz · no match");
  expect(typed(16, "abcdefghij")).toBe("…ghij · no match");
});

test("a refresh keeps the text and finds the match, and what esc puts back, by their paths", () => {
  const page = jumpPage();
  // The cursor on `readme.md`, with `src/lib/` closed.
  fold(page, 6);
  page.app.press("G");
  page.app.press(";");
  page.app.type("alt");
  expect(cursorOn(page)).toBe("alto.ts");
  // Two files arrive above it, one of them a match of `al` but not of `alt`.
  put(page, ["docs/a.md", "src/app/albatross.ts", ...PATHS]);
  expect(cursorOn(page)).toBe("alto.ts");
  expect(footer(page)).toStartWith("Jump: alt · 1 of 1");
  page.app.press("escape");
  expect(cursorOn(page)).toBe("readme.md");
  expect(files(page).join("\n")).toContain("▸ lib/");
  expect(files(page).join("\n")).toContain("▾ app/");
});

test("a match a refresh takes away gives way to the first one left", () => {
  const page = jumpPage();
  page.app.press(";");
  page.app.type("al");
  put(page, PATHS.filter((path) => path !== "src/app/alpha.ts"));
  expect(cursorOn(page)).toBe("alto.ts");
  expect(footer(page)).toStartWith("Jump: al · 1 of 1");
});

test("the jump ends when Files goes away", () => {
  const hidden = jumpPage();
  hidden.app.press(";");
  hidden.store.putSetting(DIFF_TREE_SETTING, "hidden");
  expect(footer(hidden)).not.toContain("Jump:");
  // A page too short to draw any pane.
  const short = jumpPage();
  short.app.press(";");
  short.app.resize(120, 5);
  expect(footer(short)).not.toContain("Jump:");
  short.app.resize(120, 30);
  expect(footer(short)).not.toContain("Jump:");
});

test("; works from the History and the patch, and esc gives each its keys back", () => {
  const page = jumpPage();
  for (const [reach, title] of [[["2"], "2 History"], [["3"], "3 Diff"], [["1", "H", "F"], "1 Overview"]] as const) {
    for (const key of reach) page.app.press(key);
    const before = page.text();
    page.app.press(";");
    expect(holdsKeys(page, "4 Files")).toBe(true);
    page.app.press("escape");
    expect(page.text()).toBe(before);
    expect(holdsKeys(page, title)).toBe(true);
  }
});

test("esc puts back the cursor and the view, those the wheel moved included", () => {
  const page = show({ rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { files: [...manyFiles(30), changed("zebra.ts", context(2))], commits: [commit(HEAD)] }));
  page.text();
  page.app.press("4");
  // Enough wheel reports down over the tree to scroll it.
  const top = page.screen().findIndex((line) => line.includes("4 Files"));
  for (let i = 0; i < 20; i += 1) page.app.input(`\x1b[<65;5;${top + 4}M`);
  const before = page.text();
  page.app.press(";");
  page.app.type("zeb");
  expect(cursorOn(page)).toBe("zebra.ts");
  page.app.press("escape");
  expect(page.text()).toBe(before);
});

/** What each Files row has marked: the text on a Selection's band, or `*` and it on the cursor's. */
const marks = (page: Page): string[] => {
  const { selectBg, selectCursorBg, selectCursorInk } = palette();
  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("4 Files"));
  const left = lines[top]!.search(/[┌┏]/u);
  const width = lines[top]!.slice(left + 1).search(/[┐┓]/u);
  const found: string[] = [];
  for (let y = top + 1; y < lines.length; y += 1) {
    let plain = "";
    let current = "";
    for (let x = left + 1; x <= left + width; x += 1) {
      const cell = page.app.cell(x, y);
      if (cell.bg === selectBg) plain += cell.text;
      if (cell.bg !== selectCursorBg) continue;
      current += cell.text;
      if (selectCursorInk !== null) expect(cell.fg).toBe(selectCursorInk);
    }
    if (plain !== "") found.push(plain);
    if (current !== "") found.push(`*${current}`);
  }
  return found;
};

test("the typed text is marked in every match's name, apart on the current one, and follows each key", () => {
  const page = jumpPage();
  page.app.press(";");
  expect(marks(page)).toEqual([]);
  page.app.type("A");
  // `alpha.ts` twice, then `beta.ts`, `alto.ts` and `readme.md`, which only hold it.
  expect(marks(page)).toEqual(["*aa", "a", "a", "a"]);
  page.app.type("L");
  expect(marks(page)).toEqual(["*al", "al"]);
  page.app.press("ctrl+n");
  expect(marks(page)).toEqual(["al", "*al"]);
  page.app.press("ctrl+p");
  expect(marks(page)).toEqual(["*al", "al"]);
  page.app.type("z");
  expect(marks(page)).toEqual([]);
  page.app.press("backspace");
  expect(marks(page)).toEqual(["*al", "al"]);
  page.app.press("escape");
  expect(marks(page)).toEqual([]);
  page.app.press(";");
  page.app.type("be");
  expect(marks(page)).toEqual(["*be"]);
  // The rest of the row keeps the tree's band, and `enter` takes the mark away.
  const y = page.screen().findIndex((line) => line.includes("beta.ts"));
  const x = page.screen()[y]!.indexOf("beta.ts");
  expect(page.app.cell(x + 2, y).bg).toBe(palette().focusBg);
  page.app.press("enter");
  expect(marks(page)).toEqual([]);
});

test("on the dark page the current match is marked in dark ink on its own band", () => {
  usePalette(DARK);
  const page = jumpPage();
  page.app.press(";");
  page.app.type("al");

  // The space before a name picks the tree's row over the Diff's header, which spells the path.
  const current = page.app.find(" alpha.ts")!;
  expect(page.app.cell(current.x + 1, current.y).bg).toBe(DARK.selectCursorBg);
  expect(page.app.cell(current.x + 1, current.y).fg).toBe(DARK.selectCursorInk!);
  const other = page.app.find(" alto.ts")!;
  expect(page.app.cell(other.x + 1, other.y).bg).toBe(DARK.selectBg);
});

test("a folder is never marked, and a closed one stays closed", () => {
  const page = show({ columns: 120 });
  put(page, ["apps/one.ts", "lib/apple.ts", "api.ts"]);
  fold(page, 0);
  page.app.press(";");
  page.app.type("ap");
  // `lib/apple.ts` and `api.ts`, never the folder `apps/`.
  expect(marks(page)).toEqual(["*ap", "ap"]);
  expect(files(page).join("\n")).toContain("▸ apps/");
  expect(files(page).join("\n")).toContain("▾ lib/");
});

test("wide characters, accents and emoji are marked whole", () => {
  const page = show({ columns: 120 });
  put(page, ["e\u0301tude.ts", "👩‍💻.md", "漢字.md"]);
  // `字` and `💻` are in the middle of their names, the latter the second half of one emoji.
  for (const [typed, marked] of [["漢", "漢"], ["e", "e\u0301e"], ["👩", "👩‍💻"], ["字", "字"], ["💻", "👩‍💻"]] as const) {
    page.app.press(";");
    page.app.type(typed);
    expect(marks(page)).toEqual([`*${marked}`]);
    page.app.press("escape");
  }
});

test("a cut name marks only the matched characters still drawn", () => {
  const page = show({ columns: 120 });
  // No character repeats before the extension, so each text is in the name once.
  const name = "abcdefghijklmnopqrstuvwxyz0123456789αβγδεζηθικλμνξοπρστυφχψω.ts";
  put(page, [name]);
  page.app.press(";");
  page.app.type("ab");
  expect(marks(page)).toEqual(["*ab"]);
  const drawn = files(page)[0]!.slice(1).trim();
  const [head, tail] = drawn.split("…") as [string, string];
  // Typed past the head: the ellipsis and the tail stay unmarked.
  page.app.type(name.slice(2, head.length + 3));
  expect(marks(page)).toEqual([`*${head}`]);
  // The whole name typed marks both ends, never the ellipsis.
  page.app.type(name.slice(head.length + 3));
  expect(marks(page)).toEqual([`*${head}${tail}`]);
  const only = (typed: string): string[] => {
    page.app.press("escape");
    page.app.press(";");
    page.app.type(typed);
    return marks(page);
  };
  expect(only("ψω")).toEqual(["*ψω"]);
  // Across where the head is cut: the two characters still drawn.
  expect(only(name.slice(head.length - 2, head.length + 2))).toEqual([`*${head.slice(-2)}`]);
});

test("every occurrence of the text in a name is marked, without overlaps", () => {
  const page = show({ columns: 120 });
  put(page, ["aaa.ts", "banana.ts"]);
  for (const [typed, marked] of [["aa", "aa"], ["an", "anan"], ["ana", "ana"]] as const) {
    page.app.press(";");
    page.app.type(typed);
    expect(marks(page)).toEqual([`*${marked}`]);
    page.app.press("escape");
  }
});

test("a character whose lower case is longer is marked whole, and so is every one after it", () => {
  const page = show({ columns: 120 });
  put(page, ["İaİbİ.md"]);
  for (const [typed, marked] of [["a", "a"], ["b", "b"], [".md", ".md"], ["i", "İİİ"], ["İ", "İİİ"]] as const) {
    page.app.press(";");
    page.app.type(typed);
    expect(marks(page)).toEqual([`*${marked}`]);
    page.app.press("escape");
  }
});
