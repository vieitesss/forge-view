import { expect, test } from "bun:test";
import { createTestApp, defaultTheme, drawLines, widthOf } from "tui";

import { whenHighlighted } from "../highlight.ts";
import { FENCE_FRAME_LINES, fencedLinesRead, markdownLines, type Laid } from "./markdown.ts";
import { DARK, LIGHT, usePalette } from "./palette.ts";

/** A body with a diff in it: a file's headers, a hunk's header, context, a removed and two added
 * lines, the second one past any narrow block. */
const DIFF = [
  "Before the change.",
  "",
  "```diff",
  "diff --git a/src/x.ts b/src/x.ts",
  "index 1a2b3c4..5d6e7f8 100644",
  "--- a/src/x.ts",
  "+++ b/src/x.ts",
  "@@ -1,4 +1,4 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const someVariableName = call(one, two, three);",
  "```",
  "",
  "After the change.",
].join("\n");

/** One body, laid out the way every screen with a body does and drawn onto a screen: its rows as
 * the owner sees them, and the cell each one has. */
function show(source: string, columns: number) {
  const lay = markdownLines();
  const app = createTestApp({
    columns,
    rows: 24,
    view: (frame) => drawLines(frame, frame.rect, lay(frame, source, columns).lines, 0),
  });
  const screen = app.screen();
  /** The row the text is on. */
  const rowOf = (text: string): number => {
    const y = screen.findIndex((line) => line.includes(text));
    expect(y, `${text} on screen`).toBeGreaterThanOrEqual(0);
    return y;
  };
  /** Every cell's background on a row, left to right: the band a whole-line background paints. */
  const band = (y: number): string[] => Array.from({ length: columns }, (_, x) => String(app.cell(x, y).bg));
  return { app, screen, rowOf, band };
}

test("a lay keeps the bodies it laid, and lays one again only for a width it has not seen", () => {
  const app = createTestApp({ columns: 80, rows: 4, view: () => {} });
  const lay = markdownLines();
  const first = lay(app.frame, "one", 40);
  const second = lay(app.frame, "two", 40);
  // A page lays many bodies in a frame: the ones it laid are what the next frame asks for again.
  expect(lay(app.frame, "one", 40)).toBe(first);
  expect(lay(app.frame, "two", 40)).toBe(second);
  // A width a body was not laid for is laid again, and each width the cache holds stays.
  const wide = lay(app.frame, "one", 60);
  expect(wide).not.toBe(first);
  expect(lay(app.frame, "one", 40)).toBe(first);
  expect(lay(app.frame, "one", 60)).toBe(wide);
  // The wrap is the layout's too: one body at one width has two of them, and each stays.
  const cut = lay(app.frame, "one", 40, false);
  expect(cut).not.toBe(first);
  expect(lay(app.frame, "one", 40, false)).toBe(cut);
  expect(lay(app.frame, "one", 40)).toBe(first);
});

test("a link draws its text, and keeps its address for the terminal rather than printing it", () => {
  const { app, screen, rowOf } = show(
    '<p><a href="https://github.com/acme/busy/issues/111">#111</a> and a <a href="https://github.com/acme/busy/pull/314">labelled link</a>.</p>',
    80,
  );

  // The text alone, as GitHub draws it: the address is not a second copy of the line.
  const y = rowOf("#111 and a labelled link.");
  expect(screen.join("\n")).not.toContain("https://");
  // The terminal still gets the address, so the link is still one where it can be clicked.
  expect(app.cell(screen[y]!.indexOf("#111"), y).link).toBe("https://github.com/acme/busy/issues/111");
  expect(app.cell(screen[y]!.indexOf("labelled"), y).link).toBe("https://github.com/acme/busy/pull/314");
});

test("a link with no text of its own draws its address, so it still shows and still opens", () => {
  // A body's links can have no text: an empty anchor, or a badge, which is a link around an image
  // with no alt. Its text alone would leave the address nowhere on the screen.
  const empty = show('<p>see <a href="https://x.test/a"></a> end</p>', 52);
  const badge = show('<p>see <a href="https://x.test/b"><img src="https://x.test/badge.png"></a> end</p>', 52);

  for (const [one, url] of [
    [empty, "https://x.test/a"],
    [badge, "https://x.test/b"],
  ] as const) {
    const y = one.rowOf("see");
    expect(one.screen[y]).toContain(url);
    // The address drew as the link, so the terminal still opens it where it can.
    expect(one.app.cell(one.screen[y]!.indexOf(url), y).link).toBe(url);
  }
});

test("a link whose text is only whitespace draws its address, so it still shows and still opens", () => {
  // The same root as a link with no text, in the shape a body rarely carries: a label of a space or
  // the `&nbsp;` GitHub writes, in an anchor or already written as Markdown.
  const blank = show("<p>see [ ](https://x.test/a) end</p>", 52);
  const anchor = show('<p>see <a href="https://x.test/a"> </a> end</p>', 52);
  const nbsp = show('<p>see <a href="https://x.test/a">&nbsp;</a> end</p>', 52);

  for (const one of [blank, anchor, nbsp]) {
    const y = one.rowOf("see");
    expect(one.screen[y]).toContain("https://x.test/a");
    expect(one.app.cell(one.screen[y]!.indexOf("https://x.test/a"), y).link).toBe("https://x.test/a");
  }
});

test("a tag the body conversion leaves alone draws as the text it is, inline or on a line of its own", () => {
  const { screen } = show('<custom-el>\n**hello**\n</custom-el>\n\nUse <x-a id="1">this</x-a> here.', 60);

  expect(screen.map((line) => line.trimEnd()).filter(Boolean)).toEqual(["<custom-el> hello </custom-el>", 'Use <x-a id="1">this</x-a> here.']);
});

test("an image draws as its ! and its text, so it does not read as a link", () => {
  const { screen } = show("See ![a diagram](https://x.test/img.png) here.", 60);

  expect(screen[0]?.trimEnd()).toBe("See !a diagram here.");
});

test("a table draws its columns parted by bars, with no box around it and no rule between its rows", () => {
  const { screen } = show("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |", 40);

  expect(screen.map((line) => line.trimEnd()).filter(Boolean)).toEqual(["a │ b", "──┼──", "1 │ 2", "3 │ 4"]);
});

test("a paragraph wraps at a no-break space as at any other", () => {
  const { screen } = show("aaaa bbbb\u00a0cccc dddd", 10);

  expect(screen.map((line) => line.trimEnd()).filter(Boolean)).toEqual(["aaaa bbbb", "cccc dddd"]);
});

test("a ```diff block draws each line the way GitHub does", () => {
  for (const columns of [60, 30]) {
    const { app, screen, rowOf, band } = show(DIFF, columns);
    // Added and removed lines: the line's own colour across the whole width of the block.
    expect(screen[rowOf("+const b = 3;")], `added, ${columns} wide`).toBe("  +const b = 3;");
    expect(new Set(band(rowOf("+const b = 3;"))), `added, ${columns} wide`).toEqual(new Set([`${LIGHT.addBg}`]));
    expect(app.cell(3, rowOf("+const b = 3;")).fg).toBe(LIGHT.tone.ok);
    expect(screen[rowOf("-const b = 2;")], `removed, ${columns} wide`).toBe("  -const b = 2;");
    expect(new Set(band(rowOf("-const b = 2;"))), `removed, ${columns} wide`).toEqual(new Set([`${LIGHT.delBg}`]));
    expect(app.cell(3, rowOf("-const b = 2;")).fg).toBe(LIGHT.tone.bad);
    // A hunk's header is set apart: the hunk's background, in muted text.
    expect(new Set(band(rowOf("@@ -1,4 +1,4 @@"))), `hunk, ${columns} wide`).toEqual(new Set([`${LIGHT.hunkBg}`]));
    expect(app.cell(3, rowOf("@@ -1,4 +1,4 @@")).dim).toBe(true);
    // A file's headers are neither added nor removed: the block's own background, in bold.
    for (const header of ["--- a/src/x.ts", "+++ b/src/x.ts"]) {
      expect(new Set(band(rowOf(header))), `${header}, ${columns} wide`).toEqual(new Set(["default"]));
      expect(app.cell(3, rowOf(header)).bold).toBe(true);
    }
    // The rest of the block stays code text, as GitHub leaves it.
    for (const code of ["const a = 1;", "diff --git", "index 1a2b"]) {
      expect(new Set(band(rowOf(code))), `${code}, ${columns} wide`).toEqual(new Set(["default"]));
    }
    // The block stops at its own fences.
    for (const prose of ["Before the change.", "After the change."]) {
      expect(new Set(band(rowOf(prose))), `${prose}, ${columns} wide`).toEqual(new Set(["default"]));
    }
  }
});

test("a diff line too long for the block keeps its colour on the rows it wraps onto", () => {
  const { screen, rowOf, band } = show(DIFF, 30);
  const first = rowOf("+const someVariableName");
  // The block is 28 code columns wide plus its two-space indent, so the line takes two rows.
  expect(screen[first]).toBe("  +const someVariableName = ca");
  for (const y of [first, first + 1]) expect(new Set(band(y)), `row ${y}`).toEqual(new Set([`${LIGHT.addBg}`]));
});

test("a wrapped diff line's rows after the first carry the continuation mark in the marker's column", () => {
  const { app, screen, rowOf } = show(DIFF, 30);
  const first = rowOf("+const someVariableName");
  // The mark sits in the column the line's own `+` opened, so the text the row goes on with lines up
  // under the code the first row drew past the marker.
  expect(screen[first + 1]).toBe("  ↳ll(one, two, three);");
  expect(app.cell(2, first + 1).dim).toBe(true);
});

/** A code line whose every character says where it sits: a wrap's rows, read back, are the line. */
const COUNTED = "0123456789".repeat(12);

test("a wrapped code line's rows after the first carry the continuation mark in the block's first column", () => {
  const { app, screen } = show(["Before the block.", "", "```", COUNTED, "```"].join("\n"), 80);
  // The block is 78 columns of code wide: the line takes a row of 78, and a row of what is left, which
  // opens with the mark the block's first column holds and goes on with the text one column over.
  const y = screen.indexOf(`  ${COUNTED.slice(0, 78)}`);
  expect(y, "the line's first row").toBeGreaterThanOrEqual(0);
  expect(screen[y + 1]).toBe(`  ↳${COUNTED.slice(78)}`);
  expect(app.cell(2, y + 1).dim).toBe(true);
  // Nothing of the line is hidden under the mark: its rows, read back, are the line the body wrote.
  const read = [screen[y]!, screen[y + 1]!].map((row) => row.slice(2).replace("↳", "")).join("");
  expect(read).toBe(COUNTED);
});

test("a code line that fits its block gets no continuation mark", () => {
  const { screen } = show(["```ts", "const a = 1;", "```"].join("\n"), 80);
  expect(screen.filter((row) => row.includes("↳"))).toHaveLength(0);
});

/** A body whose quoted block sits above a quoted paragraph that wraps onto an inline code span: the
 * pane's layout reads that span's row as a block's, so the two layouts have to be read back together. */
const NESTED = [
  "> > ```",
  "> > controller:",
  "> >     githubAppId: /firestartr/<CUSTOMER>/fs-<CUSTOMER>-admin/app-id # NOTE ADMIN APP",
  "> > ```",
  ">",
  "> see the `/firestartr/<CUSTOMER>/fs-<CUSTOMER>/app-id` parameter right?",
].join("\n");

test("a nested quote's block carries the mark under a quoted paragraph that wraps onto a code span", () => {
  // At 45 columns the block is narrower than its line, and the paragraph under it wraps so that one of
  // its rows holds nothing but the inline code span.
  const { rows } = laidOut(NESTED, 45, true);
  const LINE = "    githubAppId: /firestartr/<CUSTOMER>/fs-<CUSTOMER>-admin/app-id # NOTE ADMIN APP";
  const at = rows.findIndex((row) => row.includes("githubAppId"));
  expect(at, "the block's line on screen").toBeGreaterThanOrEqual(0);
  // The bars and the block's indent the line's first row opens with: every row the line goes on in
  // opens with them too, and the mark stands where the line's own first character sat.
  const head = rows[at]!;
  const furniture = head.slice(0, head.indexOf("githubAppId") - 4);
  const mine = [head];
  for (let y = at + 1; rows[y]?.startsWith(furniture); y++) mine.push(rows[y]!);
  expect(mine.length, "the line wrapped").toBeGreaterThan(1);
  for (const row of mine.slice(1)) expect(row[furniture.length], row).toBe("↳");
  // Nothing of the line is hidden under the mark: its rows, read back, are the line the body wrote.
  const read = [mine[0]!.slice(furniture.length), ...mine.slice(1).map((row) => row.slice(furniture.length + 1))].join("");
  expect(read).toBe(LINE);
});

test("every row a wrapped line goes on in holds the block's width", () => {
  const { rows } = laidOut(["```", COUNTED, "```"].join("\n"), 12, true);
  const at = rows.findIndex((row) => row.startsWith("  0123456789"));
  expect(at, "the line's first row").toBeGreaterThanOrEqual(0);
  const mine = rows.slice(at).filter((row) => row.trim() !== "");
  expect(mine.length, "the line wrapped").toBeGreaterThan(3);
  // The block is ten cells wide beside its two-space indent: every row holds all ten, the mark in the
  // first of them and nine of the line in the rest — not eight, which leaves the pane's last cell empty.
  for (const row of mine.slice(0, -1)) expect(row.length, row).toBe(12);
  expect(mine[mine.length - 1]!.length, "the row the line ends on").toBe(5);
  const read = [mine[0]!.slice(2), ...mine.slice(1).map((row) => row.slice(3))].join("");
  expect(read).toBe(COUNTED);
});

test("a block too narrow for a mark and a character keeps every character", () => {
  // A three-cell pane leaves the block one cell beside its indent: a mark there would hide the one
  // character the row holds, so the rows carry none and are cut at the block's own width.
  const { rows } = laidOut(["```", "abcdefghij", "```"].join("\n"), 3, true);
  expect(rows.join("\n")).not.toContain("↳");
  expect(
    rows
      .filter((row) => row.trim() !== "")
      .map((row) => row.slice(2))
      .join(""),
  ).toBe("abcdefghij");
});

test("a body laid for a pane under the renderer's floor has every row fit it, and says it all", () => {
  // tui's renderer lays no line narrower than four columns: asked for three, it still gives four, and
  // the pane's edge ate the last character of the row — the first code row of a three-column pane read
  // `  co`, one cell wider than the pane. The lay cuts those rows itself, on a character's edge.
  const source = ["Before the block.", "", "```ts", "const a = 1;", "```"].join("\n");
  for (const wrap of [true, false]) {
    for (let columns = 1; columns <= 8; columns += 1) {
      const { laid, rows } = laidOut(source, columns, wrap);
      for (const [at, row] of rows.entries()) {
        // A row marked for the sideways step is one row on purpose: the pane cuts it and `←`/`→` step it.
        if (laid.code[at]) continue;
        expect(widthOf(row), `${columns} columns, wrap ${wrap}: ${JSON.stringify(row)}`).toBeLessThanOrEqual(columns);
      }
      // The pane is too narrow for the renderer, not for the body: every word of it still lands on a
      // row the pane holds, in the order it was written, the continuation mark the rows carry or not.
      const read = rows
        .filter((_, at) => !laid.code[at])
        .join("")
        .replace(/[\s↳]+/gu, "");
      expect(read, `${columns} columns, wrap ${wrap}`).toContain("Beforetheblock.");
      if (wrap) expect(read, `${columns} columns`).toContain("consta=1;");
    }
  }
});

test("an indented row's wide character fits its pane at every narrow width, and the cut ends", () => {
  // The indent is narrower than the pane and the character beside it wider than what the pane has
  // left: the row opened holding its indent alone, and the cut pushed it and opened the same row
  // again, so the text was never consumed. The character takes the row without the indent instead,
  // and one wider than the pane is dropped whole, as any cut drops one it cannot fit — either way
  // the cut moves on. A cut that stops consuming never returns, so the run's own guard is what
  // reports it; the timeout is the bound this test asks for. The sweep runs past the renderer's
  // floor too, where a nested list's row comes back wider than the pane and is cut like the rest.
  const sources = [
    ["- a", "  - 漢字漢字"].join("\n"),
    "> 中文中文",
    ["1. a", "   - 🙂🙂🙂", "     > 漢🙂字"].join("\n"),
    ["    code:", "    漢字🙂漢字"].join("\n"),
  ];
  for (const source of sources) {
    for (let columns = 1; columns <= 8; columns += 1) {
      for (const wrap of [true, false]) {
        const { laid, rows } = laidOut(source, columns, wrap);
        for (const [at, row] of rows.entries()) {
          // A row marked for the sideways step is one row on purpose: the pane cuts it and `←`/`→` step it.
          if (laid.code[at]) continue;
          expect(widthOf(row), `${JSON.stringify(source)} at ${columns}, wrap ${wrap}: ${JSON.stringify(row)}`).toBeLessThanOrEqual(columns);
        }
      }
    }
  }
}, 5_000);

test("a nested list under the renderer's floor reads a character a row, and no row is its padding alone", () => {
  // The renderer lays the item's row wider than three columns, and the cut splits it. The pane holds
  // no row that is only the item's indent: the characters take a row each instead of alternating with
  // rows holding nothing but the spaces beside them.
  const { rows } = laidOut(["- a", "  - 漢字漢字"].join("\n"), 3);
  expect(rows).toEqual(["• a", "  ◦", "漢", "字", "漢", "字"]);
});

test("one item's rows carry one indent or none, at every width the pane holds them at", () => {
  // The renderer gives the item's first row a two-cell indent and the rows its line wraps onto two
  // cells more, and a four-column pane holds the first beside a 漢 and not the second: the rows
  // disagreed, the row the item's first character landed on carrying the indent and the rows under it
  // bare. The rows one item says are cut with the indent the item itself opened with, so they carry it
  // on all of them or on none — and the row holding the item's mark is not left holding the space the
  // cut put after it. Six columns hold the renderer's own rows, and they are drawn as it drew them.
  const source = ["- a", "  - 漢字漢字"].join("\n");
  expect(laidOut(source, 3).rows).toEqual(["• a", "  ◦", "漢", "字", "漢", "字"]);
  expect(laidOut(source, 4).rows).toEqual(["• a", "  ◦", "  漢", "  字", "  漢", "  字"]);
  expect(laidOut(source, 5).rows).toEqual(["• a", "  ◦", "  漢", "  字", "  漢", "  字"]);
  expect(laidOut(source, 6).rows).toEqual(["• a", "  ◦ 漢", "    字", "    漢", "    字"]);
});

test("a quote under the renderer's floor keeps its bar where the pane holds it and a character both", () => {
  // The bar and a character two cells wide need four columns between them: at three the bar would be
  // a row of its own, so the characters take the row without it.
  expect(laidOut("> 漢字漢字漢字", 3).rows).toEqual(["漢", "字", "漢", "字", "漢", "字"]);
  // Where the bar and the character do fit, every row the quote takes opens with the bar, not a bar
  // on the first row and the characters alone on the ones after it.
  expect(laidOut("> bcdef", 3).rows).toEqual(["│ b", "│ c", "│ d", "│ e", "│ f"]);
});

test("a character wider than a whole row is dropped, so a paragraph of them is no row at all", () => {
  // The cut moves on past a character no row holds, as `piecesOf` says it does: a pane one column
  // wide draws nothing of a paragraph written in characters two cells wide.
  expect(laidOut("漢字", 1).rows).toEqual([]);
});

test("a row under the renderer's floor holding only its padding is no row the pane draws", () => {
  // A table's cell bars fall where the cut ends a row: the row that would hold the bar and nothing
  // beside it is dropped rather than drawn as a bar with nothing behind it.
  const { rows } = laidOut(["| a | b |", "|---|---|", "| 漢 | 字 |"].join("\n"), 3);
  expect(rows.filter((row) => row !== "" && !/[^\s│]/u.test(row))).toEqual([]);
});

test("a bar that is the row's own text is drawn, at the width that holds it alone", () => {
  // The quote's bar and a table's are drawn before a row's text, and the cut opens a row with them;
  // a `│` the text itself holds is no opener, so the cut keeps it as the character it is.
  expect(laidOut("a│b", 1).rows).toEqual(["a", "│", "b"]);
  expect(laidOut(["```", "x│y", "```"].join("\n"), 1, true).rows).toEqual(["x", "│", "y"]);
});

test("a row the renderer lays wider than the pane is cut to it, at and above the renderer's floor", () => {
  // The renderer lays a nested item's row wider than the pane it was asked for — `  ◦ 漢` in a
  // four-column pane — and the pane's edge ate every 漢 and 字 the rows under it went on holding. The
  // lay cuts a row wider than the pane at every width, so what it says is what the pane draws.
  const source = ["- a", "  - 漢字漢字"].join("\n");
  for (const columns of [4, 5]) {
    const { rows } = laidOut(source, columns, true);
    for (const row of rows) {
      expect(widthOf(row), `${columns} columns: ${JSON.stringify(row)}`).toBeLessThanOrEqual(columns);
    }
    expect(rows.join("").replace(/\s+/gu, ""), `${columns} columns`).toContain("◦漢字漢字");
  }
});

test("a body line holding a raw tab wraps as before, not as the Diff's four-cell tab", () => {
  // A body's tab stays one cell when a row is cut, as `widthOf` counts it: the renderer turns a
  // paragraph's tab into a space and a code block's into two, and a raw tab reaching the cut is cut
  // the same way rather than as the Diff's four cells.
  expect(laidOut("a\tb", 2, true).rows).toEqual(["a", "b"]);
  expect(laidOut("a\tb", 3, true).rows).toEqual(["a b"]);
  expect(laidOut("> a\tb", 3, true).rows).toEqual(["│ a", "│ b"]);
  expect(laidOut("> a\tb", 5, true).rows).toEqual(["│ a b"]);
});

test("a prose paragraph that wraps gets no continuation mark", () => {
  const prose = "A paragraph long enough for the pane it is drawn in to break it over several rows, none of which is code.";
  const { screen } = show(prose, 40);
  expect(screen.filter((row) => row.trim()).length, "the paragraph wrapped").toBeGreaterThan(1);
  expect(screen.filter((row) => row.includes("↳"))).toHaveLength(0);
});

test("with wrapping off no row carries the continuation mark", () => {
  const { rows } = laidOut(["```", COUNTED, "```"].join("\n"), 80);
  expect(rows.filter((row) => row.includes("↳"))).toHaveLength(0);
});

test("with wrapping off a diff block's line is one row, cut where the pane ends", () => {
  const app = createTestApp({ columns: 30, rows: 24, view: () => {} });
  const lay = markdownLines();
  const laid = lay(app.frame, DIFF, 30, false);
  const rows = laid.lines.map((line) => line.map((span) => span.text).join(""));
  const at = rows.indexOf("  +const someVariableName = call(one, two, three);");
  expect(at, "the added line on one row").toBeGreaterThanOrEqual(0);
  // The row under it is the one after the block: the line took one, however long it is.
  expect(rows[at + 1]).toBe("");
  // And the rows say how far the block's code runs, which is what `←`/`→` step through.
  expect(laid.wide).toBeGreaterThan(30);
});

test("a ```patch block draws as a diff, and a fence of any other language stays code", () => {
  const patch = show(
    ["```patch", "--- a/y.ts", "+++ b/y.ts", "@@ -1 +1 @@", "-a", "+b", "```"].join("\n"),
    40,
  );
  expect(new Set(patch.band(patch.rowOf("+b")))).toEqual(new Set([`${LIGHT.addBg}`]));
  const code = show(["```ts", "-const b = 2;", "+const b = 3;", "@@ not a hunk @@", "```"].join("\n"), 40);
  expect(code.screen[code.rowOf("+const b = 3;")]).toBe("  +const b = 3;");
  for (const written of ["-const b = 2;", "+const b = 3;", "@@ not a hunk @@"]) {
    expect(new Set(code.band(code.rowOf(written))), written).toEqual(new Set(["default"]));
  }
});

/** A line wider than the pane, so a wrapped layout gives it more than one row. */
const LONG = (char: string): string => char.repeat(120);

/** `source` laid out for `columns` as the Overview lays its body: its rows as text, and the layout
 * beside them, which is what `w` off hands the pane to cut and step. */
function laidOut(source: string, columns: number, wrap = false) {
  const app = createTestApp({ columns, rows: 40, view: () => {} });
  const laid = markdownLines()(app.frame, source, columns, wrap);
  return { laid, rows: laid.lines.map((line) => line.map((span) => span.text).join("")) };
}

/** The rows `line` took: one, where wrapping is off and the row it is on is the whole of it. */
const rowsOfLine = (rows: readonly string[], line: string): string[] => rows.filter((row) => row.trim() === line);

test("a ``` block inside a ```` fence is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["````md", "```js", LONG("a"), "```", "````"].join("\n"), 80);
  expect(rowsOfLine(rows, LONG("a"))).toHaveLength(1);
  expect(laid.wide).toBeGreaterThanOrEqual(120);
  expect(laid.code.filter(Boolean).length).toBeGreaterThanOrEqual(1);
});

test("a fenced block nested in a list item is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["- item:", "", "  ```js", `  ${LONG("c")}`, "  ```"].join("\n"), 80);
  expect(rowsOfLine(rows, LONG("c"))).toHaveLength(1);
  expect(laid.wide).toBeGreaterThanOrEqual(120);
  expect(laid.code.filter(Boolean).length).toBeGreaterThanOrEqual(1);
});

test("an indented code block is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["Before the block.", "", `    ${LONG("x")}`].join("\n"), 80);
  expect(rowsOfLine(rows, LONG("x"))).toHaveLength(1);
  expect(laid.wide).toBeGreaterThanOrEqual(120);
  expect(laid.code.filter(Boolean).length).toBe(1);
});

test("an indented code block holding a fence is one row a line with wrapping off", () => {
  const { laid, rows } = laidOut(["Before the block.", "", "    ```", "    inner", "    ```"].join("\n"), 80);
  expect(rowsOfLine(rows, "```")).toHaveLength(2);
  expect(rowsOfLine(rows, "inner")).toHaveLength(1);
  expect(laid.code.filter(Boolean)).toHaveLength(3);
});

test("with wrapping on a ``` block inside a ```` fence still wraps, and nothing is stepped", () => {
  const { laid, rows } = laidOut(["````md", "```js", LONG("a"), "```", "````"].join("\n"), 80, true);
  expect(rowsOfLine(rows, LONG("a"))).toHaveLength(0);
  expect(laid.code.filter(Boolean)).toHaveLength(0);
  expect(laid.wide).toBe(0);
});

test("a body with Windows line endings draws its diff the same", () => {
  const { screen, rowOf, band } = show(DIFF.replace(/\n/g, "\r\n"), 60);
  expect(screen[rowOf("+const b = 3;")]).toBe("  +const b = 3;");
  expect(new Set(band(rowOf("+const b = 3;")))).toEqual(new Set([`${LIGHT.addBg}`]));
});

/** A body with a ```ts block whose first line is a keyword: the theme colours `const` apart from the
 * rest of the line, so a cell says which of the two the block drew. */
const TS = ["Before the block.", "", "```ts", "const count = 1;", "```", "", "After the block."].join("\n");

/** A body whose block is written in a language no other test asks for: what says the frame before
 * the highlighter read a block draws it plainly, and the one after it has its tokens. */
const LUA = ["```lua", "local count = 1", "```"].join("\n");

/** A body whose prose wraps, at a narrow width, into a row holding nothing but an inline code span:
 * such a row wears the style a code block's row does, and the ```ts block after it is what says
 * whether the layout still finds the body's blocks. */
const WRAPPED = [
  "- The pinned commit `441b93d` comes from prefapp/tfm#1386, which is still open and depends on",
  "  the renderer already calling `providers.github.pages.https_enforced`",
  "  (`packages/cdk8s_renderer/src/claims/github/pages.schema.ts`).",
  "",
  "```ts",
  "const count = 1;",
  "```",
].join("\n");

/** github-light-default's and github-dark-default's colour for a keyword, which `const` is and the
 * rest of a line is not (github-dark-default's number, for the block whose tab is widened under its
 * tokens). */
const KEYWORD = { light: "#cf222e", dark: "#ff7b72" } as const;
const NUMBER = { light: "#0550ae", dark: "#79c0ff" } as const;

/** A promise that settles once the highlighter has landed, whether it already had or not. */
const highlighted = (): Promise<void> =>
  new Promise((resolve) => {
    if (!whenHighlighted(resolve)) resolve();
  });

/** The cell `text` starts at, on the screen the app shows now. */
function at(app: ReturnType<typeof createTestApp>, text: string): { x: number; y: number } {
  const rows = app.screen();
  const y = rows.findIndex((row) => row.includes(text));
  expect(y, `${text} on screen`).toBeGreaterThanOrEqual(0);
  return { x: (rows[y] ?? "").indexOf(text), y };
}

/** `source` drawn by a screen with a body, as every screen with one draws it: the app, its lay, and
 * where a piece of the body sits on the screen as it is now. */
function coloured(source: string, columns: number, wrap = true) {
  const lay = markdownLines();
  const app = createTestApp({
    columns,
    rows: 24,
    view: (frame) => drawLines(frame, frame.rect, lay(frame, source, columns, wrap).lines, 0),
  });
  return { app, lay, at: (text: string) => at(app, text) };
}

test("a ```ts block's code takes its language's colours, with wrapping on", async () => {
  const { app, at } = await coloured(TS, 40);
  await highlighted();
  app.settle();
  // The keyword in github-light's keyword colour, the identifier and the number in theirs, over the
  // block's own background and indent.
  const keyword = at("const");
  expect(app.cell(keyword.x, keyword.y).fg).toBe(KEYWORD.light);
  expect(app.cell(at("count").x, keyword.y).fg).toBe(NUMBER.light);
  expect(app.cell(keyword.x - 1, keyword.y).bg).toBe("default");
  expect(app.screen()[keyword.y]).toBe("  const count = 1;");
});

test("a ```ts block's code takes its language's colours, with wrapping off", async () => {
  const { app, at } = await coloured(TS, 40, false);
  await highlighted();
  app.settle();
  expect(app.cell(at("const").x, at("const").y).fg).toBe(KEYWORD.light);
});

test("a ```ts block keeps its tokens where a narrow wrap leaves an inline code span on a row of its own", async () => {
  // A list item's prose wraps so that one row of it holds nothing but the code span it carries, and
  // that row is drawn in the style a block's row is: the layout's blocks must still be the body's
  // own, so the block under it takes its colours as it does at any width.
  const { app, at } = await coloured(WRAPPED, 46);
  await highlighted();
  app.settle();
  expect(app.cell(at("const").x, at("const").y).fg).toBe(KEYWORD.light);
});

test("a fenced block inside a blockquote does not stop the blocks after it taking their colours", async () => {
  const source = ["> ```ts", "> const a = 1;", "> ```", "", "```ts", "const b = 2;", "```"].join("\n");
  const { app, at } = await coloured(source, 40);
  await highlighted();
  app.settle();
  // The unquoted block is the one the quoted fence must not stand in for.
  const plain = at("const b");
  expect(app.cell(plain.x, plain.y).fg).toBe(KEYWORD.light);
  // And the quoted block takes the colours of the language its fence names too.
  const quoted = at("const a");
  expect(app.cell(quoted.x, quoted.y).fg).toBe(KEYWORD.light);
});

test("a token is drawn in the colour of the scheme the terminal is on", async () => {
  usePalette(DARK);
  try {
    const { app, at } = await coloured(TS, 40);
    await highlighted();
    app.settle();
    // github-dark's keyword, where the light page draws the same cell in github-light's.
    expect(app.cell(at("const").x, at("const").y).fg).toBe(KEYWORD.dark);
  } finally {
    usePalette(LIGHT);
  }
});

test("a tab-indented ```go block keeps its tokens, the tab widened as the renderer widens it", async () => {
  const { app, at } = await coloured(["```go", "func main() {", "\tx := 1", "}"].join("\n"), 40);
  await highlighted();
  app.settle();
  // The renderer gives the tab two spaces past the block's two-column indent, and the number under
  // them is drawn in the colour its token gives it, not in the block's own.
  const line = at("x := 1");
  expect(app.screen()[line.y]).toBe("    x := 1");
  expect(app.cell(at("1").x, line.y).fg).toBe(NUMBER.light);
});

test("a fence nothing highlights, and a ```diff block, keep the look they had", async () => {
  const unknown = await coloured(["```nonsense", "const count = 1;", "```"].join("\n"), 40);
  await highlighted();
  unknown.app.settle();
  expect(unknown.app.cell(unknown.at("const").x, unknown.at("const").y).fg).toBe(defaultTheme.code.fg ?? "default");

  // A diff is drawn line by line in GitHub's colours: the added line keeps its own ink, band and all.
  const diff = await coloured(DIFF, 60);
  await highlighted();
  diff.app.settle();
  const added = diff.at("+const b = 3;");
  expect(diff.app.cell(added.x, added.y).fg).toBe(LIGHT.tone.ok);
  expect(diff.app.cell(added.x, added.y).bg).toBe(LIGHT.addBg);
});

test("a fence word that names an Object.prototype key costs only its own block's colours", async () => {
  // `constructor` is a key of Object.prototype, not a language: the block it fences costs nothing,
  // and the block after it is coloured like any other.
  const source = ["```constructor", "const a = 1;", "```", "", "```ts", "const b = 2;", "```"].join("\n");
  const { app, at } = await coloured(source, 40);
  await highlighted();
  app.settle();
  const after = at("const b");
  expect(app.cell(after.x, after.y).fg).toBe(KEYWORD.light);
});

test("a block laid before its tokens land is drawn plainly, and laid again for the frame that has them", async () => {
  const lay = markdownLines();
  const app = createTestApp({ columns: 40, rows: 24, view: (frame) => drawLines(frame, frame.rect, lay(frame, LUA, 40).lines, 0) });
  const plain = at(app, "local count = 1");
  // The first frame, with nothing from Shiki yet: today's look, the block's own code colour.
  expect(app.cell(plain.x, plain.y).fg).toBe(defaultTheme.code.fg ?? "default");
  // That layout is no layout to keep: the frame the tokens land on is the one drawn with them.
  expect(lay(app.frame, LUA, 40).pending).toBe(true);
  await highlighted();
  app.settle();
  const inked = at(app, "local");
  expect(app.cell(inked.x, inked.y).fg).toBe(KEYWORD.light);
  const kept = lay(app.frame, LUA, 40);
  expect(kept.pending).toBe(false);
  // The layout with the tokens in it is the one the frames after it are drawn from.
  expect(lay(app.frame, LUA, 40)).toBe(kept);
});

test("a block too long for one frame is read a piece at a time, and every row ends coloured", async () => {
  // Four frames' worth of lines: the first frame cannot have read the block out, and neither can the
  // two more the assertions below draw while asking where a row is — a frame reads `FENCE_FRAME_LINES`
  // and no more, whatever the machine's load — so the block's last line is still unread when it is
  // asked about, and the coloured check at the end is of a line some frame has read.
  const rows = 4 * FENCE_FRAME_LINES;
  const source = [
    "```ts",
    ...Array.from({ length: rows }, (_, line) => `export const v${line} = compute(${line}, "s") + other.call(a, b); // note`),
    "```",
  ].join("\n");
  // The block's language is loaded before the screen's first frame is counted: a frame whose clock has
  // already run out when it reaches a block asks for no language at all, and a wait on tokens nothing
  // asked for is no wait — the frames drawn after it never leave a load the room to land.
  await coloured(["```ts", "const a = 0;", "```"].join("\n"), 40);
  await highlighted();
  const lay = markdownLines();
  /** Every layout the screen was drawn from: the last one is what the frame drew. */
  const drawn: Laid[] = [];
  // Counted from before the block's first frame: how many lines it is read for, once every frame that
  // reaches it has a language to read it in.
  const before = fencedLinesRead();
  const app = createTestApp({
    columns: 80,
    rows: 26,
    view: (frame) => {
      const laid = lay(frame, source, 80);
      drawn.push(laid);
      // The block's tail: the rows the first frames have not read yet are the ones to watch.
      drawLines(frame, frame.rect, laid.lines.slice(-25), 0);
    },
  });
  // The first frame reads its budget's lines and no more, and they are not all of the block...
  expect(fencedLinesRead() - before).toBeLessThanOrEqual(FENCE_FRAME_LINES);
  // ...so the layout it drew is still waiting on the rest, and there is none to keep.
  expect(drawn.at(-1)!.pending).toBe(true);
  // The block's last line is one of the rows no frame has read yet, and a row a frame has not read is
  // the plain code it was: the block's own colour, not a keyword's.
  const plain = at(app, `export const v${rows - 1}`);
  expect(app.cell(plain.x, plain.y).fg).toBe(defaultTheme.code.fg ?? "default");
  // The frames after it read on, until the block is read out and its last line takes the colour of
  // its keyword. How many frames that takes is the machine's business — a frame reads what its budget
  // and its clock allow — so what is counted is that no frame read past its budget, and the count
  // itself is only what stops a run that would never finish: a line a frame, which is more than the
  // four frames' worth of lines the block holds.
  let frames = 0;
  for (; drawn.at(-1)!.pending && frames < rows; frames++) {
    const seen = fencedLinesRead();
    app.settle();
    expect(fencedLinesRead() - seen, `frame ${frames}`).toBeLessThanOrEqual(FENCE_FRAME_LINES);
  }
  expect(drawn.at(-1)!.pending).toBe(false);
  // Read once, a piece a frame: no line of the block was read again for a piece already read.
  expect(fencedLinesRead() - before).toBe(rows);
  const inked = at(app, `export const v${rows - 1}`);
  expect(app.cell(inked.x, inked.y).fg).toBe(KEYWORD.light);
  // Every row read is the one layout the frames after it are drawn from.
  const kept = drawn.at(-1)!;
  expect(lay(app.frame, source, 80)).toBe(kept);
});

test("a body with more fenced blocks than the cache keeps settles, each block read once", async () => {
  // More one-line blocks than the Markdown cache has room for: a body's own blocks must not evict
  // each other, or the frames read the early ones again never stop.
  const blocks = 300;
  const source = Array.from({ length: blocks }, (_, at) => ["```ts", `const v${at} = ${at};`, "```"].join("\n")).join("\n\n");
  const lay = markdownLines();
  /** Every layout the screen was drawn from: the last one is what the frame drew. */
  const drawn: Laid[] = [];
  // Counted from before the screen's first frame: how many lines the body was read for, whether or
  // not the highlighter was already there for that frame.
  const before = fencedLinesRead();
  const app = createTestApp({
    columns: 80,
    rows: 26,
    view: (frame) => {
      const laid = lay(frame, source, 80);
      drawn.push(laid);
      drawLines(frame, frame.rect, laid.lines, 0);
    },
  });
  await highlighted();
  app.settle();
  // A frame reads its budget's lines and no more, so the blocks past it are read over the frames after.
  const frames = blocks / FENCE_FRAME_LINES;
  for (let frame = 0; frame < 2 * frames && drawn.at(-1)!.pending; frame++) app.settle();
  expect(drawn.at(-1)!.pending).toBe(false);
  // Every block was read once: no line was read again for an entry the cache had dropped.
  expect(fencedLinesRead() - before).toBe(blocks);
});

test("a wrapped block's tokens follow the row the wrap put a line's rest on", async () => {
  const source = ["```ts", `const label = "${"word ".repeat(20).trim()}";`, "```"].join("\n");
  const { app, at } = await coloured(source, 30);
  await highlighted();
  app.settle();
  const start = at("const label");
  // The first row opens the line, so it starts with the keyword; the row under it starts inside the
  // string the wrap cut, and takes the string's colour, not the colour of a word.
  expect(app.cell(start.x, start.y).fg).toBe(KEYWORD.light);
  const next = app.screen()[start.y + 1] ?? "";
  expect(next.trim().length).toBeGreaterThan(0);
  // The row opens with the continuation mark, and the string the wrap cut starts after it.
  expect(next.startsWith("  ↳")).toBe(true);
  expect(app.cell(next.search(/\S/u) + 1, start.y + 1).fg).toBe("#0a3069");
});
