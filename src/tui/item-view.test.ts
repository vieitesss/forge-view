import { afterEach, expect, test } from "bun:test";

import { fullIssue, fullPR } from "../fixtures.ts";
import type { BranchUpdateResult, CheckRun, ItemDetail, ListedPR, RepoItems } from "../github/index.ts";
import { NOTICE_MS } from "./chrome.ts";
import { commit, HEAD } from "./history-testing.ts";
import { NF } from "./icons.ts";
import { click, wheel } from "./mouse-testing.ts";
import { detail, flush, holdsKeys, link, panesOf, show, withFiles } from "./item-view-testing.ts";
import { LIGHT, usePalette } from "./palette.ts";

/** Each test draws in the light scheme, whatever one it switched to. */
afterEach(() => usePalette(LIGHT));

const check = (name: string, conclusion: string | null): CheckRun => ({
  name,
  status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
  conclusion,
  url: null,
});

/** A PR behind its base: the one state `U` writes from. */
const behind = (repo: string, number: number): ItemDetail =>
  detail(fullPR(repo, number), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } });

/** An open PR as its repository's listing carries it: the fields a row's flag slots read. */
const listed = (repo: string, number: number, extra: Partial<ListedPR> = {}): ListedPR => ({
  ...fullPR(repo, number),
  checks: null,
  reviewDecision: null,
  copilot: null,
  inFlight: false,
  ...extra,
});

test("a PR's page draws the header, its tabs and its body", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken.", links: [link(12, "closing"), link(20, "mention")] }), {
      reviewDecision: "CHANGES_REQUESTED",
      copilot: { verdict: "blue", pending: false },
      checks: [check("unit", "FAILURE"), check("lint", "SUCCESS"), check("e2e", "SUCCESS"), check("docs", "SUCCESS")],
      merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true },
    }),
  );

  const text = page.text();

  expect(text).toContain("Home › acme/busy#7");
  expect(text).toContain(`${NF.pullRequest} open`);
  expect(text).toContain("acme/busy#7");
  expect(text).toContain("owner · updated 6m ago");
  expect(text).toContain("Fix the thing");
  expect(text).toContain("changes requested");
  expect(text).toContain("1/4 checks failing");
  expect(text).toContain("Needs a closer look");
  // A space sits between each flag's glyph and its word, as the Preview draws them.
  expect(text).toContain(`${NF.changes} changes requested`);
  expect(text).toContain(`${NF.dot} 1/4 checks failing`);
  expect(text).toContain(`${NF.copilot} Needs a closer look`);
  expect(text).toContain("behind base");
  expect(text).toContain("2 Links");
  expect(text).toContain("1 Overview");
  expect(text).toContain("2 History");
  expect(text).toContain("3 Diff");
  expect(text).toContain("Because it is broken.");
});

test("the corner says when the page was fetched, and the Item's own line when it changed on GitHub", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  // The page's own reload lands, so the corner ages the listing instead of saying it is reloading.
  page.screen();
  await flush();
  const lines = page.screen();

  expect(lines[0]).toContain("fetched just now");
  expect(lines[0]).not.toContain("updated");
  expect(lines.join("\n")).toContain("owner · updated 6m ago");
});

test("an Issue's page carries no PR health and no Diff tab", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me" })));

  const text = page.text();

  expect(text).toContain("Home › acme/busy#12");
  expect(text).toContain(`${NF.issueOpened} open`);
  expect(text).toContain("Pin me");
  expect(text).not.toContain("3 Diff");
  expect(text).not.toContain("checks failing");

  page.app.press("3");
  page.app.press("4");
  page.app.press("g");
  page.app.press("f");
  expect(page.text()).toContain("tab focus");
  expect(page.text()).not.toContain("3 Diff");
  expect(page.text()).not.toContain("4 Files");
});

test("at 120 columns 1 to 4 and go/gh/gd/gf focus the page's panes", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, withFiles());

  // The numbers put the keys on each pane: 1 and 3 the right pane's two tabs, 2 and 4 the left.
  page.app.press("1");
  expect(page.text()).toContain("Body of 7");
  expect(page.text()).not.toContain("same line");
  page.app.press("2");
  expect(page.text()).toContain("space fold");
  page.app.press("3");
  expect(page.text()).toContain("same line");
  page.app.press("4");
  expect(page.text()).toContain("┏ 4 Files");

  // The chords go to the same panes, and `gf` reveals a hidden tree.
  page.app.press("1");
  page.app.press("g");
  page.app.press("o");
  expect(page.text()).toContain("Body of 7");
  page.app.press("g");
  page.app.press("h");
  expect(page.text()).toContain("┏ 2 History");
  page.app.press("g");
  page.app.press("d");
  expect(page.text()).toContain("same line");
  page.app.press("F");
  expect(page.text()).not.toContain("┏ 4 Files");
  page.app.press("g");
  page.app.press("f");
  expect(page.text()).toContain("┏ 4 Files");
});

test("at 40 columns the page draws both columns and keeps the labels it has room for", () => {
  const page = show({ columns: 40, rows: 12 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 20 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { body })));

  const lines = page.screen();

  // Both columns draw at 40 columns: the left column's History pane and folded Files label, and the
  // right pane's Overview. Every line stays inside the terminal.
  expect(lines.join("\n")).toContain("2 History");
  expect(lines.join("\n")).toContain("4 Files");
  expect(lines.join("\n")).toContain("1 Overview");
  expect(lines.every((line) => [...line].length <= 40)).toBe(true);
  expect(page.text()).not.toMatch(/lines \d+–\d+ of \d+/);
});

test("U asks in the footer, and y updates the branch in a popup", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  expect(page.text()).not.toContain("Update branch?");

  page.app.press("U");
  expect(page.screen().at(-1)).toContain("Update branch? y/n");

  page.app.press("y");
  await flush();

  expect(page.updates).toEqual(["acme/busy#7"]);
  const lines = page.screen();
  expect(lines.at(-1)).not.toContain("Branch updated");
  expect(lines.at(-1)).toContain("1/2/3/4 panes");
  const top = lines.findIndex((line) => line.includes("Notice"));
  expect(lines[top]).toContain("╭  Notice  ");
  expect(lines[top + 1]).toContain("Branch updated");
});

test("one popup shows at a time: a newer notice replaces y's Copied popup", async () => {
  let land: (result: BranchUpdateResult) => void = () => {};
  const page = show({
    updateBranch: () =>
      new Promise((resolve) => {
        land = resolve;
      }),
  });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));
  page.app.press("U");
  page.app.press("y");
  page.app.press("y");
  expect(page.text()).toContain("Copied");

  page.clock.advance(500);
  land({ status: "updated" });
  await flush();

  const text = page.text();
  expect(text).toContain("╭  Notice  ");
  expect(text).toContain("Branch updated");
  expect(text).not.toContain("Copied");
});

test("a notice leaves the popup on its own once its time is up, with no key pressed", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  page.app.press("y");
  await flush();
  expect(page.text()).toContain("Branch updated");
  expect(page.screen().at(-1)).not.toContain("Branch updated");

  // Where the deadline falls is chrome.ts's rule: here the screen just reads it on a draw, and the
  // frame past it drops the sentence and has the page's keys back, with no key pressed.
  page.clock.advance(NOTICE_MS * 2);
  expect(page.text()).not.toContain("Branch updated");
  expect(page.screen().at(-1)).toContain("1/2/3/4 panes");
});

test("any other key cancels U's question", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  page.app.press("n");
  await flush();

  expect(page.updates).toEqual([]);
  expect(page.screen().at(-1)).toContain("1/2/3/4 panes");
});

test("a second U while the update runs is ignored, and the footer says so", async () => {
  let calls = 0;
  const page = show({
    updateBranch: () => {
      calls += 1;
      return new Promise(() => {});
    },
  });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  page.app.press("y");
  await flush();
  expect(calls).toBe(1);

  page.app.press("U");
  await flush();

  expect(calls).toBe(1);
  expect(page.screen().at(-1)).toContain("Update already running");
});

test("U on a PR that is not behind its base says why it wrote nothing", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  // No question, because there is nothing to write, and no silence either: the popup says it.
  expect(page.screen().at(-1)).not.toContain("Update branch?");
  expect(page.screen().at(-1)).not.toContain("branch is up to date with its base");
  expect(page.text()).toContain("╭  Error  ");
  expect(page.text()).toContain("branch is up to date with its base");
  expect(page.updates).toEqual([]);
});

test("U says a merged PR is merged, rather than that its branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  // A merged PR is behind its base by definition: there is no open branch left to write.
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { state: "MERGED" }), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  const text = page.text();
  expect(text).toContain("Error");
  expect(text).toContain("pull request is merged");
  expect(text).not.toContain("up to date");
  expect(page.screen().at(-1)).not.toContain("pull request is merged");
  expect(page.updates).toEqual([]);
});

test("U says a closed PR is closed, rather than that its branch is up to date", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { state: "CLOSED" }), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  const text = page.text();
  expect(text).toContain("Error");
  expect(text).toContain("pull request is closed");
  expect(text).not.toContain("up to date");
  expect(page.screen().at(-1)).not.toContain("pull request is closed");
  expect(page.updates).toEqual([]);
});

test("U says the viewer cannot update a branch GitHub gives it no right to write", () => {
  const page = show();
  page.store.track("acme/busy");
  // Behind its base, so the branch does need catching up: the reason it is not written is who asks.
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: false } }));

  page.app.press("U");

  const text = page.text();
  expect(text).toContain("Error");
  expect(text).toContain("you cannot update this branch");
  expect(text).not.toContain("up to date");
  expect(page.screen().at(-1)).not.toContain("you cannot update this branch");
  expect(page.updates).toEqual([]);
});

test("U says a conflicting branch conflicts", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: true } }));

  page.app.press("U");

  expect(page.text()).toContain("the branch conflicts with its base");
  expect(page.screen().at(-1)).not.toContain("the branch conflicts with its base");
});

test("an error notice from the page wraps at a narrow width", () => {
  const page = show({ columns: 32, rows: 18 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: true } }),
  );

  page.app.press("U");

  const lines = page.screen();
  const top = lines.findIndex((line) => line.includes("╭  Error  "));
  const bottom = lines.findIndex((line, y) => y > top && line.includes("╰"));
  const inside = lines.slice(top + 1, bottom).join("\n");
  expect(top).toBeGreaterThan(-1);
  expect(bottom - top).toBeGreaterThan(2);
  expect(inside).toContain("the branch conflicts");
  expect(inside).toContain("its base");
});

test("an Item that will not arrive says so instead of loading forever", async () => {
  // A repository outside the Allowlist is never fetched: the page knows no Item can arrive.
  const untracked = show({ repo: "other/untracked", number: 99 });
  expect(untracked.screen()[1]).toContain("not tracked");
  expect(untracked.refreshed).toEqual([]);

  // A number no PR and no Issue answers to: the page knows once its fetch has come back empty.
  const missing = show({ repo: "acme/busy", number: 999 });
  missing.store.track("acme/busy");
  missing.screen();
  await flush();

  expect(missing.refreshed).toEqual(["acme/busy#999 (pr)", "acme/busy#999 (issue)"]);
  expect(missing.screen()[1]).toContain("not found");
});

test("an Item that is not there draws no age and offers only the keys that work", async () => {
  const missing = show({ repo: "acme/busy", number: 999 });
  missing.store.track("acme/busy");
  missing.screen();
  await flush();

  const lines = missing.screen();

  // The body says what is not there; the corner has no age to report, so it says nothing at all.
  expect(lines[1]).toContain("not found");
  expect(lines[0]).not.toContain("loading…");
  expect(lines[0]).not.toContain("fetched");
  // The footer offers the keys this screen still answers, and no other: the tabs, the split and
  // the Links list have nothing to act on.
  expect(lines.at(-1)).toBe("R reload · ? help · q back");
  expect(lines.at(-1)).not.toContain("1/2 panes");
  expect(lines.at(-1)).not.toContain("L Links");

  // `R` still asks GitHub again, and is the one key it offers beyond the help and the way out.
  missing.app.press("R");
  await flush();
  expect(missing.refreshed).toEqual([
    "acme/busy#999 (pr)",
    "acme/busy#999 (issue)",
    "acme/busy#999 (pr)",
    "acme/busy#999 (issue)",
    "acme/busy",
  ]);
});

/** A repository listing of one open PR: the row an Item page opens from before its detail lands. */
const listedPage = (body: string): RepoItems => ({
  repo: "acme/busy",
  url: "https://github.com/acme/busy",
  openPRs: [
    listed("acme/busy", 7, {
      title: "Fix the thing",
      body,
      links: [link(12, "closing")],
      checks: "FAILURE",
      reviewDecision: "CHANGES_REQUESTED",
    }),
  ],
  openIssues: [],
  closedPRsLast30Days: [],
  closedLast30Days: [],
});

/** The rows below the top bar that say they are loading: the corner's own `reloading…` is not one. */
const waiting = (text: string): string[] => text.split("\n").slice(1).filter((line) => line.includes("loading…"));

test("an Item the listing carries draws at once, and only the detail's regions load", async () => {
  const page = show();
  page.store.track("acme/busy");
  await page.store.putRepo("acme/busy", listedPage("# Why\n\nBecause it is broken."));

  // The listing Item carries the header and the Overview's body: the first frame draws both.
  const overview = page.text();
  expect(overview).toContain("Home › acme/busy#7");
  expect(overview).toContain(`${NF.pullRequest} open`);
  expect(overview).toContain("acme/busy#7");
  expect(overview).toContain("Fix the thing");
  expect(overview).toContain(`${NF.changes} changes requested`);
  expect(overview).toContain(`${NF.dot} checks failing`);
  expect(overview).toContain("1 Link");
  expect(overview).toContain("Because it is broken.");
  // The right pane already draws the listing's Overview; the detail's own left panes say they load.
  const { divider, titles } = panesOf(page);
  const right = page.screen().slice(titles).map((line) => line.slice(divider + 1)).join("\n");
  expect(right).not.toContain("loading…");
  expect(waiting(overview)).toHaveLength(2);

  // The History pane keeps the keys while the right pane stays on the Overview.
  page.app.press("2");
  const history = page.text();
  expect(history).toContain("Fix the thing");
  expect(history).toContain("Because it is broken.");
  expect(waiting(history)).toHaveLength(2);

  // The Diff replaces the right pane: the History and the Diff's own pane are what still load.
  page.app.press("3");
  const diff = page.text();
  expect(diff).toContain("Fix the thing");
  expect(diff).not.toContain("Because it is broken.");
  expect(diff.split("\n").slice(1).join("\n").match(/loading…/g)).toHaveLength(2);

  page.app.press("1");
  expect(page.text()).toContain("Because it is broken.");
});

/** The rule under the Overview's tabs: how far it has scrolled, or nothing there. */
const tabsLine = (text: string): string => text.match(/↑ \d+ more lines?/)![0]!;

test("the detail lands under the page without moving the body", async () => {
  const page = show({ rows: 20 });
  page.store.track("acme/busy");
  const body = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the body.`).join("\n\n");
  await page.store.putRepo("acme/busy", listedPage(body));

  page.app.press("j");
  page.app.press("j");
  const scrolled = tabsLine(page.text());
  // The first line has scrolled off the top: the frame below is what the detail must not move.
  expect(page.text()).not.toContain("Line 1 of the body.");

  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", body })));

  expect(tabsLine(page.text())).toBe(scrolled);
  expect(page.text()).not.toContain("Line 1 of the body.");
});

test("a tab the owner picked before the detail lands stays the tab on screen", async () => {
  const page = show();
  page.store.track("acme/busy");
  await page.store.putRepo("acme/busy", listedPage("# Why\n\nBecause it is broken."));

  page.app.press("2");
  expect(holdsKeys(page, "2 History")).toBe(true);
  expect(page.text()).toContain("Because it is broken.");

  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7, { title: "Fix the thing", body: "# Why\n\nBecause it is broken." }), { commits: [commit(HEAD)] }));

  const history = page.text();
  expect(waiting(history)).toEqual([]);
  expect(history).toContain("2 History · 1");
  expect(history).toContain("Because it is broken.");
});

test("o opens the Item on GitHub and y copies its link", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  page.app.press("o");
  page.app.press("y");

  expect(page.opened).toEqual(["https://github.com/acme/busy/pull/7"]);
  expect(page.app.copied()).toEqual(["https://github.com/acme/busy/pull/7"]);
});

test("R reloads this Item, forced, and its repository listing", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));
  page.screen();

  expect(page.refreshed).toEqual(["acme/busy#7 (pr)"]);

  page.app.press("R");
  await flush();

  expect(page.refreshed).toEqual(["acme/busy#7 (pr)", "acme/busy#7 (pr)", "acme/busy"]);
});

test("the base-branch note draws the sync octicon in the text colour and the alert in red", () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  const lines = page.screen();
  const y = lines.findIndex((line) => line.includes("behind base"));
  const line = lines[y]!;

  expect(line).toContain(`${NF.sync} behind base`);
  // The sync octicon is the terminal's text colour; the words it sits beside are the muted ones.
  expect(page.app.cell(line.indexOf(NF.sync), y).fg).not.toBe(LIGHT.tone.muted);

  const clashing = show();
  clashing.store.track("acme/busy");
  clashing.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "CONFLICTING", status: "DIRTY", viewerCanUpdateBranch: false } }));

  const clash = clashing.screen();
  const at = clash.findIndex((row) => row.includes("conflicts with base"));

  expect(clash[at]).toContain(`${NF.alert} conflicts with base`);
  expect(clashing.app.cell(clash[at]!.indexOf(NF.alert), at).fg).toBe(LIGHT.tone.bad);
});

test("an Issue's header says the Issue it hangs under, whether it is pinned, then its Links", () => {
  const page = show({ number: 12 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    12,
    detail(fullIssue("acme/busy", 12, { title: "Pin me", links: [{ repo: "acme/busy", number: 280, kind: "parent" }, link(30, "mention")] })),
  );
  page.store.pin("acme/busy", 12);

  expect(page.text()).toContain("sub-issue of #280 · pinned on Home · 2 Links");

  // An Issue under nothing and pinned nowhere says so by leaving both parts out.
  const plain = show({ number: 12 });
  plain.store.track("acme/busy");
  plain.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12)));

  expect(plain.text()).not.toContain("sub-issue of");
  expect(plain.text()).not.toContain("pinned on Home");
});

test("the Item page's header draws labels under the flags, in their place without flags, and no row without them", () => {
  const labels = [
    { name: "bug", color: "d73a4a" },
    { name: "documentation", color: "0075ca" },
  ];

  const flagged = show();
  flagged.store.track("acme/busy");
  flagged.store.putItem(
    "acme/busy",
    7,
    detail(fullPR("acme/busy", 7, { title: "Fix the thing", labels }), { reviewDecision: "CHANGES_REQUESTED" }),
  );
  const flaggedLines = flagged.screen();
  const flagsY = flaggedLines.findIndex((line) => line.includes("changes requested"));
  const labelsY = flaggedLines.findIndex((line) => line.includes("bug") && line.includes("documentation"));
  expect(labelsY).toBe(flagsY + 1);
  const labelRow = flaggedLines[labelsY]!;
  expect(labelRow.indexOf("bug")).toBeLessThan(labelRow.indexOf("documentation"));
  expect(flagged.app.cell(labelRow.indexOf("bug"), labelsY).bg).toBe("#d73a4a");
  expect(flagged.app.cell(labelRow.indexOf("bug"), labelsY).fg).toBe("#000000");

  const unflagged = show({ number: 12 });
  unflagged.store.track("acme/busy");
  unflagged.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "Pin me", labels: [labels[0]!] })));
  const unflaggedLines = unflagged.screen();
  const titleY = unflaggedLines.findIndex((line) => line.includes("Pin me"));
  const aloneY = unflaggedLines.findIndex((line) => line.includes("bug"));
  expect(aloneY).toBe(titleY + 1);
  expect(unflaggedLines[aloneY + 1]?.trim()).toBe("");

  const plain = show({ number: 12 });
  plain.store.track("acme/busy");
  plain.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { title: "No labels here" })));
  const plainLines = plain.screen();
  const plainTitleY = plainLines.findIndex((line) => line.includes("No labels here"));
  expect(plainLines[plainTitleY + 1]?.trim()).toBe("");
});

test("the footer lists the tabs the Item has, its Links count, and U only where it writes", () => {
  const issuePage = show({ columns: 180, number: 12 });
  issuePage.store.track("acme/busy");
  issuePage.store.putItem("acme/busy", 12, detail(fullIssue("acme/busy", 12, { links: [link(30, "mention")] })));

  const issueFooter = issuePage.screen().find((line) => line.includes(" panes ·"))!;

  expect(issueFooter).toContain("1/2 panes · tab focus · H history · j k scroll · < > = width · w wrap · L Links (1)");
  expect(issueFooter).not.toContain("U update branch");

  const behindPage = show({ columns: 180 });
  behindPage.store.track("acme/busy");
  behindPage.store.putItem("acme/busy", 7, behind("acme/busy", 7));
  expect(behindPage.screen().find((line) => line.includes(" panes ·"))).toContain(
    "1/2/3/4 panes · tab focus · H history · F files · j k scroll · < > = width · w wrap · L Links (0) · U update branch",
  );

  const upToDate = show({ columns: 180 });
  upToDate.store.track("acme/busy");
  upToDate.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7), { merge: { mergeable: "MERGEABLE", status: "CLEAN", viewerCanUpdateBranch: true } }));
  expect(upToDate.screen().find((line) => line.includes(" panes ·"))).not.toContain("U update branch");
});

test("the Overview's footer keeps its first keys, the help and the way out at 80 columns", () => {
  const page = show({ columns: 80, rows: 24 });
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, detail(fullPR("acme/busy", 7)));

  const footer = page.screen().at(-1)?.trimEnd() ?? "";
  expect(footer).toBe("1/2/3/4 panes · tab focus · o y link · R reload · / search · ? help · q back");
  expect([...footer].length).toBeLessThanOrEqual(80);
});

test("a PR's page draws the whole screen", () => {
  const page = show({ columns: 120, rows: 30 });
  page.store.track("acme/busy");
  page.store.putItem(
    "acme/busy",
    7,
    detail(
      fullPR("acme/busy", 7, {
        title: "Fix the thing",
        body: "# Why\n\nBecause it is broken.",
        links: [link(12, "closing")],
        labels: [
          { name: "bug", color: "d73a4a" },
          { name: "documentation", color: "0075ca" },
        ],
      }),
      {
        reviewDecision: "CHANGES_REQUESTED",
        checks: [check("unit", "FAILURE"), check("lint", "SUCCESS")],
        merge: { mergeable: "MERGEABLE", status: "BEHIND", viewerCanUpdateBranch: true },
      },
    ),
  );

  expect(page.screen().map((line) => line.trimEnd()).join("\n")).toMatchInlineSnapshot(`
    "Home › acme/busy#7                                                                                            reloading…
      open  acme/busy#7                                                                             owner · updated 6m ago
     Fix the thing
      changes requested ·  1/2 checks failing ·  behind base · 1 Link
      bug   documentation

     ┌ 2 History ──────────────────────┐ ┏ 1 Overview · 3 Diff ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
     │   All changes                  │ ┃Why                                                                             ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃Because it is broken.                                                           ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┃                                                                                ┃
     ┌ 4 Files ────────────────────────┐ ┃                                                                                ┃
     │                            +0 −0│ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     │                                 │ ┃                                                                                ┃
     └─────────────────────────────────┘ ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
    ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
    1/2/3/4 panes · tab focus · H history · F files · j k scroll · o y link · R reload · / search · ? help · q back"
  `);
});

test("`?` names the tab and groups the page's keys, and lists every key the page answers, at 80 and at 160 columns", () => {
  for (const columns of [80, 160]) {
    const page = show({ columns, rows: 60 });
    page.store.track("acme/busy");
    page.store.putItem("acme/busy", 7, withFiles());
    page.text();

    // The Overview: the tabs and the panes, then the keys the body and its links answer.
    page.app.press("?");
    const overview = page.text();
    expect(overview).toContain("Keys on the Overview");
    expect(overview).toMatch(/\/\s+open Search/);
    expect(overview).toContain("? or esc close");
    expect(overview).toContain("Help: ? or esc close");
    for (const name of ["Everywhere", "Item page"]) expect(overview).toContain(name);
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q h esc", "ctrl-c", "1 2 3 4", "go gh gd gf", "L", "U", "p", "o", "y"]) {
      expect(overview).toContain(key);
    }
    // `tab`, H, F and the column's width keys are offered at every width, since the page always splits.
    for (const text of ["switch between History, Files and the right pane", "show or hide the History pane (remembered)", "show or hide the Files pane (remembered)", "narrow, widen or reset the left column", "< > ="]) {
      expect(overview).toContain(text);
    }
    expect(overview).not.toContain("cycle tabs");
    page.app.press("?");

    // The History: its own entry list words the movement, and owns the keys the entries answer.
    page.app.press("2");
    page.app.press("?");
    const history = page.text();
    expect(history).toContain("Keys on the History");
    expect(history).toMatch(/\/\s+open Search/);
    for (const name of ["Everywhere", "Item page", "History"]) expect(history).toContain(name);
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q esc", "ctrl-c", "1 2 3 4", "go gh gd gf", "L", "U", "p", "space", "h l", "gd", "o / y"]) {
      expect(history).toContain(key);
    }
    for (const text of ["switch between History, Files and the right pane", "show or hide the History pane (remembered)", "show or hide the Files pane (remembered)", "narrow, widen or reset the left column"]) {
      expect(history).toContain(text);
    }
    expect(history).not.toContain("cycle tabs");
    page.app.press("?");

    // The Diff: every key the Diff answers, under the sections the keymap gives them.
    page.app.press("3");
    page.app.press("?");
    const diff = page.text();
    expect(diff).toContain("Keys on the Diff");
    expect(diff).toMatch(/\/\s+open Search/);
    for (const name of ["Everywhere", "Item page", "Diff", "Diff, tree focused", "Diff, diff focused"]) {
      expect(diff).toContain(name);
    }
    for (const key of ["j k, ↑ ↓", "d u, ctrl-d ctrl-u", "gg / G", "/", "R", "?", "q esc", "ctrl-c", "1 2 3 4", "go gh gd gf", "L", "U", "tab", "] / [", "} / {", "space", "F", "< > =", "s", "w", "o / y", "l", "enter", "h", "h l", "0"]) {
      expect(diff).toContain(key);
    }
    expect(diff).toContain("show or hide the History pane (remembered)");
    expect(diff).toContain("narrow, widen or reset the left column");
  }
});

test("on an Item GitHub says is not there, ? shows only the keys that work, as its footer does", async () => {
  const missing = show({ repo: "acme/busy", number: 999, columns: 140, rows: 30 });
  missing.store.track("acme/busy");
  missing.screen();
  await flush();

  missing.app.press("?");

  const box = missing.text();
  expect(box).toContain("R");
  expect(box).toContain("reload this Item from GitHub");
  expect(box).toContain("q h esc");
  // Nothing the page needs a body or a tab strip for: no tabs, no split, no Links list.
  expect(box).not.toContain("1 2 3");
  expect(box).not.toContain("narrow, widen or reset the left column");
  expect(box).not.toContain("the Links list");
  expect(box).not.toContain("scroll the body");
});

test("no mouse report answers or cancels U's question", async () => {
  const page = show();
  page.store.track("acme/busy");
  page.store.putItem("acme/busy", 7, behind("acme/busy", 7));

  page.app.press("U");
  wheel(page, "behind base", "down");
  click(page, "behind base");
  expect(page.screen().at(-1)).toContain("Update branch? y/n");

  page.app.press("y");
  await flush();
  expect(page.updates).toEqual(["acme/busy#7"]);
});
