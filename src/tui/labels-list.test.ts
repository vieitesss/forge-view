import { afterEach, expect, test } from "bun:test";
import { createTestApp } from "tui";

import { fakeClock } from "../fake-clock.ts";
import { fullPR, listing, pr } from "../fixtures.ts";
import type { Label } from "../github/index.ts";
import { openStore } from "../store/index.ts";
import type { Store } from "../store/index.ts";
import { screenStack } from "./app.ts";
import { NO_COMMITS } from "./github-testing.ts";
import { homeScreen } from "./home.ts";
import { detail, holdsKeys, panesOf, show } from "./item-view-testing.ts";
import { click, wheel } from "./mouse-testing.ts";
import { LIGHT, usePalette } from "./palette.ts";
import { PREVIEW_MIN_COLUMNS } from "./preview.ts";
import type { Screen as TuiScreen } from "./screen.ts";

afterEach(() => usePalette(LIGHT));

const label = (name: string, color = "d73a4a"): Label => ({ name, color });

/** The Item page on `labels`, with the store tracked and the detail cached. */
const onItem = (labels: Label[], options: { columns?: number; rows?: number } = {}): ReturnType<typeof show> => {
  const page = show(options);
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", labels })));
  page.text();
  return page;
};

/** Home over `store`, for a test that reaches Home's Preview and the Repository view through `r`. */
const homeOn = (store: Store, options: { columns?: number; rows?: number } = {}) => {
  const clock = fakeClock();
  const pushed: string[] = [];
  let redraw = (): void => {};
  const stub = (): TuiScreen => ({
    breadcrumb: () => [],
    draw: () => null,
    key: () => false,
    hints: () => "",
    encode: () => ({ stack: { s: "home" }, panes: [] }),
    helpTitle: () => "",
    help: () => [],
  });
  const home = homeScreen({
    store,
    poller: { status: () => ({ repos: [], backedOffUntil: null }), refreshRepo: async () => {}, refreshMissing: () => {}, backOff: () => {}, watchDefaultBranch: () => () => {} },
    clock,
    githubTransport: NO_COMMITS,
    open: () => {},
    redraw: () => redraw(),
    item: (repo, number) => {
      pushed.push(`${repo}#${number}`);
      return stub();
    },
    localBranch: () => stub(),
  });
  const stack = screenStack(home, { quit: () => {}, clock });
  const app = createTestApp({ columns: options.columns ?? 120, rows: options.rows ?? 30, view: stack.view, keys: stack.key });
  redraw = () => app.frame.redraw();
  const settle = (): string[] => {
    app.frame.redraw();
    app.settle();
    return app.screen();
  };
  return { app, store, pushed, screen: settle, text: () => settle().join("\n") };
};

/** Home holding one In-flight PR with `labels`, as the store lists it. */
const onHome = async (labels: Label[], options: { columns?: number; rows?: number } = {}) => {
  const store = openStore(":memory:", fakeClock());
  store.track("acme/busy");
  await store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", labels })]));
  const screen = homeOn(store, options);
  screen.text();
  return screen;
};

/** The Labels box's rows on screen: its borders and the lines inside it. */
const boxOf = (lines: readonly string[], title = "Labels of acme/busy#7") => {
  const top = lines.findIndex((line) => line.includes(title));
  const left = lines[top]!.indexOf("┏");
  const right = lines[top]!.lastIndexOf("┓");
  const bottom = lines.findIndex((line, y) => y > top && line[left] === "┗");
  return {
    top,
    bottom,
    left,
    right,
    inner: lines.slice(top + 1, bottom).map((line) => line.slice(left + 1, right).trim()),
    border: lines[bottom] ?? "",
  };
};

test("t opens the Labels list over the Item page with every Label and the count", () => {
  const page = onItem([label("bug"), label("docs", "0075ca")]);
  expect(page.text()).not.toContain("Labels of acme/busy#7");
  expect(onItem([label("bug"), label("docs", "0075ca")], { columns: 200 }).text()).toContain("t Labels (2)");

  page.app.press("t");
  const text = page.text();
  expect(text).toContain("Labels of acme/busy#7");
  expect(text).toContain("2 Labels");
  expect(text).toContain("bug");
  expect(text).toContain("docs");
  const lines = page.screen();
  expect(lines.filter((line) => line.includes("bug") && line.includes("docs")).length).toBe(1);
  const box = boxOf(lines);
  const bugRow = lines.findIndex((line, y) => y > box.top && y < box.bottom && line.includes("bug"));
  const docsRow = lines.findIndex((line, y) => y > box.top && y < box.bottom && line.includes("docs"));
  expect(page.app.cell(lines[bugRow]!.indexOf("bug"), bugRow).bg).toBe("#d73a4a");
  expect(page.app.cell(lines[docsRow]!.indexOf("docs"), docsRow).bg).toBe("#0075ca");
  expect(text).toContain("Labels: j k scroll · d u page · gg G ends · t esc h q close");
});

test("t opens the Labels list over every Item page tab, Diff included", () => {
  for (const [key, title] of [["1", "Overview"], ["2", "History"], ["3", "Diff"], ["4", "Files"]] as const) {
    const page = onItem([label("bug")]);
    page.app.press(key);
    expect(holdsKeys(page, `${key} ${title}`)).toBe(true);
    page.app.press("t");
    expect(page.text()).toContain("Labels of acme/busy#7");
    expect(page.text()).toContain("bug");
    expect(page.screen().at(-1)).toContain("Labels:");
  }
});

test("the Labels list at 120 columns keeps its labels and keys across a resize", () => {
  const labels = Array.from({ length: 30 }, (_, i) => label(`label-${String(i + 1).padStart(2, "0")}`));
  const page = onItem(labels, { columns: 120, rows: 20 });

  page.app.press("t");
  expect(page.text()).toContain("Labels of acme/busy#7");
  expect(page.text()).toContain("30 Labels");
  expect(page.text()).toContain("label-01");
  expect(page.text()).not.toContain("label-30");

  page.app.resize(160, 20);
  expect(page.text()).toContain("Labels of acme/busy#7");
  expect(page.text()).toContain("label-01");
  page.app.resize(120, 20);
  expect(page.text()).toContain("label-01");
  page.app.press("G");
  expect(page.text()).toContain("label-30");
  page.app.press("escape");
  expect(page.text()).not.toContain("Labels of acme/busy#7");
});

test("t opens the Labels list over Home's Preview and the Repository view's", async () => {
  const home = await onHome([label("bug"), label("docs", "0075ca")]);
  expect(home.text()).toContain("t Labels");
  expect(home.text()).toContain("Preview");
  home.app.press("t");
  expect(home.text()).toContain("Labels of acme/busy#7");
  expect(home.text()).toContain("2 Labels");
  expect(home.screen().at(-1)).toContain("Labels: j k scroll");

  const repo = await onHome([label("bug"), label("docs", "0075ca")]);
  repo.app.press("r");
  repo.app.press("2");
  expect(repo.text()).toContain("PRs · open");
  expect(repo.text()).toContain("t Labels");
  repo.app.press("t");
  expect(repo.text()).toContain("Labels of acme/busy#7");
  expect(repo.text()).toContain("2 Labels");
  expect(repo.text()).toContain("bug");
  expect(repo.screen().at(-1)).toContain("Labels: j k scroll");
});

test("t opens the Labels list over the list where no Preview is drawn", async () => {
  for (const view of ["home", "repo"]) {
    const screen = await onHome([label("bug")], { columns: PREVIEW_MIN_COLUMNS - 1, rows: 30 });
    if (view === "repo") {
      screen.app.press("r");
      screen.app.press("2");
    }
    expect(screen.text()).not.toContain("Preview");
    screen.app.press("t");
    expect(screen.text()).toContain("Labels of acme/busy#7");
    expect(screen.text()).toContain("bug");
  }
});

test("one Label reads 1 Label in the box and t Labels (1) in the Item page footer", () => {
  const page = onItem([label("bug")], { columns: 200 });
  expect(page.text()).toContain("t Labels (1)");
  page.app.press("t");
  expect(page.text()).toContain("1 Label");
  expect(page.text()).not.toContain("2 Labels");
});

test("t opens the Labels list before the Item's detail lands", async () => {
  const page = show();
  page.store.track("acme/busy");
  await page.store.putRepo(
    "acme/busy",
    listing("acme/busy", [pr("acme/busy", 7, { title: "Fix the thing", labels: [label("bug")] })]),
  );
  expect(page.text()).toContain("Fix the thing");
  page.app.press("t");
  expect(page.text()).toContain("Labels of acme/busy#7");
  expect(page.text()).toContain("bug");
});

test("t does nothing with no Labels, and the Item page footer leaves it out", async () => {
  const page = onItem([]);
  expect(page.text()).not.toContain("t Labels");
  page.app.press("t");
  expect(page.text()).not.toContain("Labels of acme/busy#7");
  expect(page.text()).not.toContain("Labels:");
  expect(page.text()).toContain("1 Overview");

  const home = await onHome([]);
  home.app.press("t");
  expect(home.text()).not.toContain("Labels of acme/busy#7");
  expect(home.screen().at(-1)).not.toContain("Labels:");
});

test("t, esc, h and q close the Labels list and hand the Item page its keys back", () => {
  for (const key of ["t", "escape", "h", "q"]) {
    const page = onItem([label("bug")]);
    page.app.press("t");
    expect(page.text()).toContain("Labels of acme/busy#7");

    page.app.press(key);
    const text = page.text();
    expect(text).not.toContain("Labels of acme/busy#7");
    expect(text).not.toContain("Labels:");
    expect(text).toContain("1/2/3/4 panes");
    expect(text).toContain("1 Overview");
  }
});

test("other keys do nothing to the page under the Labels list", () => {
  const page = onItem([label("bug")]);
  page.app.press("t");
  const before = page.screen();

  for (const key of ["2", "3", "enter", "o"]) page.app.press(key);
  expect(page.screen()).toEqual(before);
  expect(page.opened).toEqual([]);

  page.app.press("t");
  page.app.press("o");
  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
});

test("only one of the Labels and Links lists is open at a time", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7, { title: "Fix the thing", labels: [label("bug")], links: [{ repo: "acme/busy", number: 12, kind: "closing" }] })),
  );
  page.text();

  page.app.press("L");
  expect(page.text()).toContain("Links of acme/busy#7");
  page.app.press("t");
  expect(page.text()).toContain("Links of acme/busy#7");
  expect(page.text()).not.toContain("Labels of acme/busy#7");
  expect(page.screen().at(-1)).toContain("Links:");

  page.app.press("L");
  expect(page.text()).not.toContain("Links of acme/busy#7");
  page.app.press("t");
  expect(page.text()).toContain("Labels of acme/busy#7");
  page.app.press("L");
  expect(page.text()).toContain("Labels of acme/busy#7");
  expect(page.text()).not.toContain("Links of acme/busy#7");
  expect(page.screen().at(-1)).toContain("Labels:");
});

test("many Labels scroll with j k d u gg G, and the border marks the lines past the box", () => {
  const labels = Array.from({ length: 30 }, (_, i) => label(`label-${String(i + 1).padStart(2, "0")}`));
  const page = onItem(labels, { columns: 60, rows: 18 });
  page.app.press("t");
  expect(page.text()).toContain("30 Labels");

  const initial = boxOf(page.screen());
  expect(initial.inner[0]).toBe("label-01");
  expect(initial.border).toContain("↓");
  expect(initial.border).not.toContain("↑");

  page.app.press("j");
  expect(boxOf(page.screen()).inner[0]).toBe("label-02");
  page.app.press("k");
  expect(boxOf(page.screen()).inner[0]).toBe("label-01");

  page.app.press("d");
  const paged = boxOf(page.screen());
  expect(paged.inner[0]).not.toBe("label-01");
  expect(paged.border).toContain("↑");
  page.app.press("u");
  expect(boxOf(page.screen()).inner[0]).toBe("label-01");

  page.app.press("G");
  const last = boxOf(page.screen());
  expect(last.inner).toContain("label-30");
  expect(last.border).toContain("↑");
  expect(last.border).not.toContain("↓");

  page.app.press("g");
  page.app.press("g");
  const first = boxOf(page.screen());
  expect(first.inner[0]).toBe("label-01");
  expect(first.border).toContain("↓");
});

test("a long Label name wraps whole in the box, never cut", () => {
  const name = "a-very-long-label-name-that-cannot-fit-on-one-line-and-must-wrap-whole-without-an-ellipsis";
  const page = onItem([label(name)], { columns: 60, rows: 30 });
  page.app.press("t");
  const lines = page.screen();
  const box = boxOf(lines);

  expect(box.inner.length).toBeGreaterThan(1);
  expect(box.inner.join("")).toBe(name);
  expect(lines.slice(box.top, box.bottom + 1).join("\n")).not.toContain("…");
});

test("`?` names the Labels list and its keys over it, and closing help returns to the list", () => {
  const page = onItem([label("bug")]);
  page.app.press("t");
  page.app.press("?");

  const box = page.text();
  expect(box).toContain("Labels list");
  expect(box).toContain("j k, ↑ ↓");
  expect(box).toContain("t esc h q");

  page.app.press("?");
  const back = page.text();
  expect(back).not.toContain("Keys on the Overview");
  expect(back).toContain("Labels of acme/busy#7");
  expect(back).toContain("Labels: j k scroll");
});

test("the Labels list closes when a refresh moves the focus off the Item it was opened on", async () => {
  for (const view of ["home", "repo"]) {
    const screen = await onHome([label("bug")]);
    if (view === "repo") {
      screen.app.press("r");
      screen.app.press("2");
    }
    screen.app.press("t");
    expect(screen.text()).toContain("Labels of acme/busy#7");

    await screen.store.putRepo("acme/busy", listing("acme/busy", [pr("acme/busy", 8, { title: "Another thing" })]));
    const lines = screen.screen();
    expect(lines.join("\n")).not.toContain("Labels of");
    expect(lines.at(-1)).not.toContain("Labels:");
    expect(lines.at(-1)).toContain("j/k move");
    screen.app.press("enter");
    expect(screen.pushed).toEqual(["acme/busy#8"]);
  }
});

test("the Labels list draws nothing where it has no room, dims nothing and holds no key", () => {
  const page = show({ columns: 160, rows: 11 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { labels: [label("bug")] })));

  const { titles, divider } = panesOf(page);
  expect(page.screen()[titles]![divider + 1]).toBe("┏");
  page.app.press("t");
  const lines = page.screen();
  expect(lines.join("\n")).not.toContain("Labels of");
  expect(lines.at(-1)).not.toContain("Labels:");
  expect(lines[titles]![divider + 1]).toBe("┏");
  expect(page.app.cell(divider + 1, titles).dim).toBe(false);

  page.app.press("o");
  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);

  page.app.resize(160, 30);
  page.app.press("t");
  const roomy = page.screen();
  expect(roomy.join("\n")).toContain("Labels of acme/busy#7");
  expect(roomy[titles]![1]).toBe("┌");
  expect(page.app.cell(1, titles).dim).toBe(true);
  page.app.press("o");
  expect(page.opened).toHaveLength(1);
});

test("the Labels box over the page draws the whole screen", () => {
  const page = onItem([label("bug"), label("docs", "0075ca")]);
  page.app.press("t");
  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     Fix the thing
      review needed
      bug   docs

     ┌ 2 History ──────────────────────┐ ┌ 1 Overview · 3 Diff ───────────────────────────────────────────────────────────┐
     │ ┏  Labels of acme/busy#7   2 Labels ┓ y of 7                                                                       │
     │ ┃ bug                               ┃                                                                              │
     │ ┃ docs                              ┃                                                                              │
     │ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛                                                                              │
     │                                                                                                                    │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     └─────────────────────────────────┘ │                                                                                │
     ┌ 4 Files ────────────────────────┐ │                                                                                │
     │                            +0 −0│ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     │                                 │ │                                                                                │
     └─────────────────────────────────┘ └────────────────────────────────────────────────────────────────────────────────┘
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    Labels: j k scroll · d u page · gg G ends · t esc h q close"
  `);
});

test("the wheel or a click on the Labels box forgets a half `g`, also at its end", () => {
  const labels = Array.from({ length: 30 }, (_, i) => label(`label-${String(i + 1).padStart(2, "0")}`));
  const page = onItem(labels, { columns: 60, rows: 18 });
  page.app.press("t");
  page.app.press("G");
  const atEnd = boxOf(page.screen()).inner;
  const { top, left } = boxOf(page.screen());
  const inBox = { x: left + 2, y: top + 3 };

  for (const mouse of [(): void => wheel(page, inBox, "down"), (): void => click(page, inBox)]) {
    page.app.press("g");
    mouse();
    page.app.press("g");
    expect(boxOf(page.screen()).inner).toEqual(atEnd);
    // The second `g` is a first one, which this key forgets.
    page.app.press("G");
  }
});

test("the wheel over the Labels box scrolls it a line a report, and a click does nothing", () => {
  const labels = Array.from({ length: 30 }, (_, i) => label(`label-${String(i + 1).padStart(2, "0")}`));
  const page = onItem(labels, { columns: 60, rows: 18 });
  page.app.press("t");
  const { top, left } = boxOf(page.screen());
  const inBox = { x: left + 2, y: top + 3 };

  wheel(page, inBox, "down", 2);
  expect(boxOf(page.screen()).inner[0]).toBe("label-03");
  wheel(page, inBox, "up", 5);
  expect(boxOf(page.screen()).inner[0]).toBe("label-01");

  click(page, inBox);
  click(page, inBox);
  expect(boxOf(page.screen()).inner[0]).toBe("label-01");
  // Under the box, nothing moves.
  wheel(page, { x: 30, y: 17 }, "down");
  expect(boxOf(page.screen()).inner[0]).toBe("label-01");
});
