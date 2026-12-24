// What a Debug comment writes of a screen: its entry in the `stack`, and the panes it drew as the data
// behind them — the box, the border, the rows, where its keys are, and a Mark as its codes rather than
// the icons a list draws. Every screen records its panes through this, so the keys are held here.

import { expect, test } from "bun:test";

import type { Item, ListedPR } from "../github/index.ts";
import { encodedPane, keySet, keysOf, markCodes, paneLog } from "./encode.ts";
import type { ItemRow } from "./item-list.ts";

/** A PR as a row of a list holds it: the Item, and the PR it is, saying the same of both. */
const rowOf = (changes: Partial<ListedPR> = {}): ItemRow => {
  const pr: ListedPR = {
    repo: "acme/busy",
    number: 7,
    kind: "pr",
    title: "Fix the thing",
    state: "OPEN",
    author: "owner",
    url: "https://github.com/acme/busy/pull/7",
    updatedAt: "2024-01-01T00:00:00.000Z",
    body: "",
    isDraft: false,
    mergedAt: null,
    closedAt: null,
    labels: [],
    links: [],
    checks: null,
    reviewDecision: null,
    copilot: { verdict: null, pending: false },
    inFlight: false,
    ...changes,
  };
  const { repo, number, kind, title, state, author, url, updatedAt, body, isDraft, mergedAt, closedAt, labels } = pr;
  return { item: { repo, number, kind, title, state, author, url, updatedAt, body, isDraft, mergedAt, closedAt, labels, links: [] }, pr };
};

/** An Issue as a list row holds it: no PR behind it, so no review, checks or Verdict to say. */
const issue = (state: "OPEN" | "CLOSED"): ItemRow => {
  const item: Item = { ...rowOf().item, kind: "issue", number: 9, title: "Slow startup", state };
  return { item, pr: null };
};

test("a pane is written with what it says, and nothing for what a pane is by default", () => {
  const box = { x: 4, y: 2, columns: 30, rows: 10 };
  // Nothing said of it: just a box, with the name the file calls it by.
  expect(encodedPane("top", box)).toEqual({ p: "top", b: [4, 2, 30, 10] });
  // A border, the inset inside it, the title on it, where the keys stand and how far it scrolled.
  expect(encodedPane("list", box, { bd: "s", in: [1, 1, 1, 2], t: "Your PRs", cur: 0, sc: 3, wrap: true, keys: "j k" })).toEqual({
    p: "list",
    b: [4, 2, 30, 10],
    bd: "s",
    in: [1, 1, 1, 2],
    t: "Your PRs",
    cur: 0,
    sc: 3,
    wrap: 1,
    keys: "j k",
  });
  // A pane drawn without a border, with its content at its first cell, says neither: the pane's own
  // default is that shape, and a field that says nothing is a key the file does not carry.
  expect(encodedPane("foot", box, { bd: "n", in: [0, 0, 0, 0], t: "", keys: "", wrap: false, sc: 0 })).toEqual({ p: "foot", b: [4, 2, 30, 10] });
});

test("the panes a screen records are the ones its last draw put up, with the text a cut row hid", () => {
  const log = paneLog();
  // A line before any pane is open belongs to no pane: a screen records rows only after it opens one.
  log.line("nowhere");
  log.open("list", { x: 0, y: 1, columns: 20, rows: 4 }, { bd: "s", t: "List" });
  log.at({ cur: 1, sc: 2 });
  log.line("whole row");
  log.line("shown…", "the whole row this one cut");
  // The row it was cut from is the index `cut` keys it by: the third row drawn, so index 1.
  expect(log.panes()).toEqual([
    {
      p: "list",
      b: [0, 1, 20, 4],
      bd: "s",
      t: "List",
      cur: 1,
      sc: 2,
      rows: ["whole row", "shown…"],
      cut: { 1: "the whole row this one cut" },
    },
  ]);
  // A row that was cut and then shows whole says nothing of what it hid.
  log.open("pre", { x: 20, y: 1, columns: 10, rows: 4 });
  log.line("whole row", "whole row");
  expect(log.panes()[1]).toEqual({ p: "pre", b: [20, 1, 10, 4], rows: ["whole row"] });
  // A fresh draw starts a fresh picture: what the last one drew is gone.
  log.clear();
  expect(log.panes()).toEqual([]);
});

test("a row's marks are written as codes, so the file carries no glyph and no word", () => {
  // An open PR, approved, its checks passing, Copilot recommending an approval.
  expect(
    markCodes(rowOf({ reviewDecision: "APPROVED", checks: "SUCCESS", copilot: { verdict: "green", pending: false } })),
  ).toBe("o rv=ap ci✓ cv=ok");
  // The state is the first code, and a draft, a merged PR and a closed one say it there.
  const stateOf = (changes: Partial<ListedPR>): string => markCodes(rowOf(changes)).split(" ")[0] as string;
  expect(stateOf({ isDraft: true })).toBe("d");
  expect(stateOf({ state: "MERGED", mergedAt: "2024-01-02T00:00:00.000Z" })).toBe("m");
  expect(stateOf({ state: "CLOSED", closedAt: "2024-01-02T00:00:00.000Z" })).toBe("c");
  // A review asked for and not given is the one GitHub reports as no decision, and a Verdict asked
  // for and not yet given has no code: the review it waits on says it.
  expect(markCodes(rowOf({ reviewDecision: "REVIEW_REQUIRED", checks: "PENDING", copilot: { verdict: null, pending: true } }))).toBe("o rv=rq ci•");
  expect(markCodes(rowOf({ reviewDecision: "CHANGES_REQUESTED", checks: "FAILURE", copilot: { verdict: "yellow", pending: false } }))).toBe(
    "o rv=ch ci✗ cv=chg",
  );
  expect(markCodes(rowOf({ copilot: { verdict: "blue", pending: false } }))).toBe("o rv=rq cv=look");
  // An Issue has a state and nothing else: no review, no checks, no Verdict.
  expect(markCodes(issue("OPEN"))).toBe("o");
  expect(markCodes(issue("CLOSED"))).toBe("c");
});

test("a footer's words become the keys it offers, and its words never land in the file", () => {
  expect(keysOf("j/k scroll preview · enter open · L Links · ? all keys")).toBe("j/k enter L ?");
  // No words at all is no keys: a footer that says nothing offers nothing.
  expect(keysOf("")).toBe("");
  // A box's keys are its own shortcuts, in the order the box lists them.
  expect(keySet(["1 2", "ctrl-o", "?"])).toBe("1 2 ctrl-o ?");
});
