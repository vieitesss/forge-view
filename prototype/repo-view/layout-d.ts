// PROTOTYPE, throwaway (GitHub issue #82). Layout D, the owner's direction after A, B and C: Code is laid
// out as the Item page and the Local branch page are, History over Files beside one right pane, and PRs
// and Issues are tabs on the same single row. The left column is the app's own (src/tui/wide-page.ts).

import { split, text, truncate, wrap, type Frame, type Rect, type StyleInput } from "tui";

import type { Commit } from "../../src/github/index.ts";
import { ago } from "../../src/home.ts";
import { drawClosedTab, drawPane, drawPaneMarks, drawRail, drawTabRow, paneTitleWords, type TabTitle } from "../../src/tui/chrome.ts";
import { diffOwns } from "../../src/tui/diff-keys.ts";
import { DIFF_TREE_SETTING, DIFF_VIEW_SETTING, DIFF_WRAP_SETTING, createDiffView, diffAnswer, diffTop, drawDiffPanes, forgetDiff, type DiffView } from "../../src/tui/diff-view.ts";
import { NF } from "../../src/tui/icons.ts";
import type { RepoDeps } from "../../src/tui/repo-view.ts";
import type { Intent, Screen } from "../../src/tui/screen.ts";
import { createWideColumn, isWide, nextPane, pageRect, type WidePane } from "../../src/tui/wide-page.ts";
import { BRANCH, COMMITS, detailOf, REPO } from "./data.ts";
import { itemsLabel, itemsScreen, plainKey, README, rest, shell } from "./layouts.ts";
import { filePane, historyPane, linkKeys, treePane, type Pane } from "./panes.ts";

type Tab = "code" | "prs" | "issues";
const TABS: readonly Tab[] = ["code", "prs", "issues"];

/** What the right pane shows, and so what its border names. */
type Shown = { kind: "readme" } | { kind: "file"; path: string } | { kind: "commit"; commit: Commit; view: DiffView };

/** The Diff's keys that mean something on a landed commit: it takes no Notes. */
const COMMIT_HINTS = "j k scroll · space fold · ] [ file · } { hunk · s split · w wrap · h l scroll";

export function layoutD(deps: RepoDeps): Screen {
  let tab: Tab = "code";
  let shown: Shown = { kind: "readme" };
  let wide = true;
  /** Whether the open commit's whole message shows, however little that leaves its Diff. */
  let whole = false;
  const views = new Map<string, DiffView>();
  const right = filePane(deps, README);
  const prs = itemsScreen(deps, "pr");
  const issues = itemsScreen(deps, "issue");
  const items = (): Screen | null => (tab === "prs" ? prs : tab === "issues" ? issues : null);
  const diff = (): DiffView | null => (shown.kind === "commit" ? shown.view : null);

  const column = createWideColumn({
    store: deps.store,
    historySetting: "prototype.repo.history",
    hasFiles: () => true,
    diffView: diff,
    forgetChord: () => {},
  });

  /** Puts something in the right pane, leaving the keys where they are. */
  const show = (next: Shown): true => {
    forgetDiff(diff());
    shown = next;
    whole = false;
    right.show(next.kind === "file" ? next.path : README);
    history.mark(next.kind === "commit" ? next.commit : null);
    return true;
  };
  const openCommit = (commit: Commit): true => {
    const view =
      views.get(commit.oid) ??
      createDiffView({ kind: "commit", commit }, detailOf(commit).files, {
        remembered: { view: deps.store.setting(DIFF_VIEW_SETTING), wrap: deps.store.setting(DIFF_WRAP_SETTING) },
        remember: (key, value) => deps.store.putSetting(key, value),
        repo: REPO,
        commit: commit.oid,
      });
    views.set(commit.oid, view);
    // One choice for the pane, whichever Diff it lists: a view kept from before `F` follows it.
    view.treeShown = deps.store.setting(DIFF_TREE_SETTING) !== "hidden";
    show({ kind: "commit", commit, view });
    // The keys stay in History, the first commit as the next, so `j enter` walks them. With one pane at
    // a time the commit could not be seen from there, so the page goes to it.
    if (!wide) column.setFocus("diff");
    return true;
  };
  const history = historyPane(deps, openCommit);
  const tree = treePane(deps, (path) => {
    show({ kind: "file", path });
    column.setFocus("diff");
    return true;
  }, () => (shown.kind === "file" ? shown.path : null));

  /** Steps the right pane back to the README. Keys in the left column stay there; keys in the right pane
   * go to the row that opened what it showed, while that row is on screen beside it. With one pane at a
   * time they go to the README itself. */
  const stepBack = (): true => {
    const from: WidePane = shown.kind === "commit" ? "history" : "files";
    show({ kind: "readme" });
    if (!wide) column.setFocus("diff");
    else if (column.focus === "diff" && (from === "history" ? column.historyShown() : column.filesShown())) column.setFocus(from);
    return true;
  };

  /** The Diff as a pane of the layout, whichever of its two halves has the keys. */
  const diffPane = (view: DiffView, half: "files" | "diff"): Pane => ({
    hints: half === "files" ? "j k move · enter jump to file · space fold · h l fold/unfold" : `m ${whole ? "less" : "message"} · ${COMMIT_HINTS}`,
    draw: () => {},
    top: () => void diffTop(view),
    key(input, frame) {
      view.focus = half === "files" ? "tree" : "diff";
      const answer = diffAnswer(view, input, frame, {
        clock: deps.clock,
        notice: (notice) => deps.emitNotice?.(notice),
        answer: (each, on) => (typeof each === "object" && (each.kind === "open" || each.kind === "copied") ? linkKeys(input, on, each.url, deps) : each !== false),
      });
      // `enter` on a file in the tree goes to its patch, and the page's keys go with it.
      if (half === "files" && (view.focus as string) === "diff") column.setFocus("diff");
      return answer !== false ? answer : diffOwns(input);
    },
  });
  const pane = (): Pane => {
    const view = diff();
    if (column.focus === "history") return history;
    if (view !== null) return diffPane(view, column.focus);
    return column.focus === "files" ? tree : right;
  };

  const titleOf = (which: WidePane): TabTitle => {
    // `H` and `F` name their panes as they do on the Item page, where there is a column to hide them
    // in. Below 150 columns they do nothing there or here, so a title offers the chord that opens it.
    if (which === "history") return { number: wide ? "H" : "gh", words: `History · ${COMMITS.length}` };
    // The one pane that lists two things says which: the branch's tree, or the open commit's files.
    if (which === "files")
      return { number: wide ? "F" : "gf", words: shown.kind === "commit" ? `Files of commit ${shown.commit.abbreviatedOid} · ${shown.view.files.length}` : `Files · ${BRANCH}` };
    if (shown.kind === "commit") return { number: "commit", words: shown.commit.abbreviatedOid };
    return { number: shown.kind === "file" ? shown.path : README, words: "" };
  };

  /** Writes a pane's title again over the one the Diff's own module gave it. */
  function retitle(frame: Frame, rect: Rect, title: TabTitle, focused: boolean): string {
    const ink: StyleInput = focused ? frame.theme.primary : frame.theme.muted;
    const line = focused ? "━" : "─";
    const words = truncate(paneTitleWords(title), Math.max(0, rect.columns - 4));
    const { styles } = frame;
    text(frame, rect.x + 1, rect.y, line.repeat(Math.max(0, rect.columns - 2)), styles.style(focused ? frame.theme.border : frame.theme.muted), rect);
    text(frame, rect.x + 1, rect.y, ` ${words} `, styles.style(ink), rect);
    text(frame, rect.x + 2, rect.y, words.slice(0, title.number.length), styles.style({ ...ink, bold: true }), rect);
    return words;
  }

  /** The open commit: its message and who, when and where on top, then its Diff, in one border. */
  function drawCommit(frame: Frame, rect: Rect, treeRect: Rect | null, { commit, view }: Extract<Shown, { kind: "commit" }>): void {
    const { styles, theme } = frame;
    const focused = column.focus === "diff";
    const inner = drawPane(frame, rect, { title: paneTitleWords(titleOf("diff")), hint: titleOf("diff").number, focused });
    const { body, pr, files } = detailOf(commit);
    const lines: Array<{ words: string; style: StyleInput }> = wrap(commit.headline, inner.columns).map((words) => ({ words, style: { bold: true } }));
    lines.push({ words: [commit.author, ago(commit.committedDate, deps.clock()), ...(pr === null ? [] : [`${NF.pullRequest} #${pr}`])].join(" · "), style: theme.muted });
    if (body !== "") lines.push({ words: "", style: {} }, ...body.split("\n").flatMap((line) => (line === "" ? [""] : wrap(line, inner.columns))).map((words) => ({ words, style: {} })));

    // The message takes a third of the pane until `m` asks for all of it, and always leaves a Diff.
    const room = whole ? Math.max(1, rect.rows - 6) : Math.max(3, Math.floor(rect.rows / 3));
    const cut = lines.length > room;
    const head = cut ? lines.slice(0, room - 1) : lines;
    if (cut) head.push({ words: `… ${lines.length - head.length} more lines${whole ? "" : " · m shows the whole message"}`, style: theme.muted });
    head.forEach(({ words, style }, at) => text(frame, inner.x, inner.y + at, truncate(words, inner.columns), styles.style(style), inner));

    const patch = rest(rect, head.length + 1);
    if (patch.rows < 3) return;
    const added = files.reduce((sum, file) => sum + file.additions, 0);
    const removed = files.reduce((sum, file) => sum + file.deletions, 0);
    const totals: TabTitle = { number: `${files.length} ${files.length === 1 ? "file" : "files"}`, words: `· +${added} −${removed}` };
    view.focus = column.focus === "files" ? "tree" : "diff";
    drawDiffPanes(frame, { area: rect, tree: treeRect, patch }, view, theme, deps.clock(), totals, undefined, column.focus !== "history");
    // The Diff's own top border becomes a rule across the pane that holds both.
    const edge = styles.style(focused ? theme.border : theme.muted);
    text(frame, patch.x, patch.y, focused ? "┣" : "├", edge, patch);
    text(frame, patch.x + patch.columns - 1, patch.y, focused ? "┫" : "┤", edge, patch);
    if (treeRect === null) return;
    const title = retitle(frame, treeRect, titleOf("files"), column.focus === "files");
    if (view.tree.top > 0) drawPaneMarks(frame, treeRect, { title, above: view.tree.top });
  }

  function drawRight(frame: Frame, rect: Rect, treeRect: Rect | null): void {
    if (shown.kind === "commit") drawCommit(frame, rect, treeRect, shown);
    else right.draw(frame, rect, column.focus === "diff", shown.kind === "file" ? shown.path : README);
  }

  /** The commit's files alone, for the narrow page: the wide one draws them with their Diff. */
  function drawCommitFiles(frame: Frame, rect: Rect, view: DiffView): void {
    view.focus = "tree";
    // The Diff's module draws both halves at once, so its patch goes to a rect with no rows.
    drawDiffPanes(frame, { area: rect, tree: rect, patch: { ...rect, rows: 0 } }, view, frame.theme, deps.clock(), titleOf("diff"), undefined, true);
    const title = retitle(frame, rect, titleOf("files"), true);
    if (view.tree.top > 0) drawPaneMarks(frame, rect, { title, above: view.tree.top });
  }

  function drawCode(frame: Frame, body: Rect): void {
    const area = pageRect(frame, body);
    wide = isWide(body.columns);
    if (!wide) {
      column.endDrag();
      const order: readonly WidePane[] = ["history", "files", "diff"];
      const rects = split(area, "rows", order.map((which) => (which === column.focus ? -1 : 1)));
      order.forEach((which, at) => {
        const rect = rects[at]!;
        const view = diff();
        if (which !== column.focus) drawClosedTab(frame, rect, titleOf(which));
        else if (which === "history") history.draw(frame, rect, true, titleOf(which));
        else if (which === "diff") drawRight(frame, rect, null);
        else if (view !== null) drawCommitFiles(frame, rect, view);
        else tree.draw(frame, rect, true, titleOf(which));
      });
      return;
    }
    column.settleFocus();
    if (!column.columnShown()) column.endDrag();
    const layout = column.columnOf(area);
    if (layout.rail !== null) drawRail(frame, layout.rail, ["H", "F"]);
    if (layout.history !== null) {
      if (layout.historyFolded) drawClosedTab(frame, layout.history, titleOf("history"));
      else history.draw(frame, layout.history, column.focus === "history", titleOf("history"));
    }
    const open = layout.files !== null && !layout.filesFolded ? layout.files : null;
    if (layout.files !== null && layout.filesFolded) drawClosedTab(frame, layout.files, titleOf("files"));
    else if (open !== null && shown.kind !== "commit") tree.draw(frame, open, column.focus === "files", titleOf("files"));
    drawRight(frame, layout.right, open);
  }

  /** The footer's pane keys, in the Item page's own words where the column is up. */
  const paneHints = (): string[] => {
    if (wide) return ["tab focus", "H history", "F files"];
    if (column.focus === "history") return ["gf files"];
    return [column.focus === "files" ? "tab right pane" : "tab files", "gh history"];
  };

  /** Puts the keys on a pane from anywhere, showing it when it is hidden. */
  const goTo = (to: WidePane): true => {
    tab = "code";
    if (to === "diff" || !wide) column.setFocus(to);
    else column.focusLeft(to);
    return true;
  };

  return shell(deps, {
    crumb: [REPO],
    items,
    pane,
    wantsMouse: () => tab === "code" && wide && column.columnShown(),
    go(place): boolean | Intent {
      if (place === "p" || place === "i") {
        tab = place === "p" ? "prs" : "issues";
        return true;
      }
      if (place === "r" && shown.kind !== "readme") show({ kind: "readme" });
      return goTo(place === "h" ? "history" : place === "f" ? "files" : "diff");
    },
    // `go` and `gd` name the right pane on the Item page: here they reach it and leave what it shows.
    second: (letter) => (letter === "o" || letter === "d") && goTo("diff"),
    draw(frame, body) {
      const listed = items();
      // Today's view draws its own two tabs on the first row; the one row here takes it over.
      if (listed) void listed.draw(frame, body);
      else drawCode(frame, rest(body));
      const strip: Rect = { ...body, rows: 1 };
      text(frame, strip.x, strip.y, " ".repeat(strip.columns), 0, strip);
      drawTabRow(frame, strip, ["Code", itemsLabel("pr", prs), itemsLabel("issue", issues)], TABS.indexOf(tab));
    },
    own(input, frame) {
      const plain = plainKey(input);
      if (input.name === "mouse") return tab === "code" && column.mouseKey(input, frame);
      const to = plain && /^[1-3]$/.test(input.text) ? TABS[Number(input.text) - 1] : undefined;
      if (to !== undefined) {
        tab = to;
        return true;
      }
      if (tab !== "code") return false;
      if (wide && column.paneKey(input, frame)) return true;
      if (!wide) {
        if (input.name === "tab") {
          // As on the narrow Diff: the tree and what it opens. History is the chord's, as it is there.
          if (column.focus !== "history") column.setFocus(nextPane(["files", "diff"], column.focus, input.shift));
          return true;
        }
        // The column's own keys: there is no column here to hide or widen.
        if (plain && input.text !== "" && "HF<>=".includes(input.text)) return true;
      }
      if (shown.kind === "commit" && column.focus === "diff" && plain && input.text === "m") {
        whole = !whole;
        return true;
      }
      const back = input.name === "escape" || (plain && input.text === "h" && column.focus === "diff" && shown.kind === "file");
      return back && shown.kind !== "readme" ? stepBack() : false;
    },
    hints: () => {
      const listed = items();
      if (listed) return listed.hints().replace("1/2 gp/gi", "1-3 tabs");
      return [...(shown.kind === "readme" ? [] : ["esc README"]), ...paneHints(), pane().hints, "1-3 tabs"].join(" · ");
    },
    get help() {
      return [
        ["1 2 3", "Code, PRs, Issues"],
        ["gp gi", "PRs, Issues"],
        ["gh gf", "Code, on History or on Files, showing the pane when hidden"],
        ["go gd", "Code, on the right pane"],
        ["gr", "Code, on the README"],
        ["enter", "History: show the commit and stay; Files: open the file and go to it"],
        ["esc", "from a file or a commit: the README; then back"],
        ["tab / shift+tab", wide ? "walk History, Files and the right pane" : "Files or the right pane"],
        ["H F", "show or hide History, Files (150 columns or wider)"],
        ["< > =", "the left column's width (150 columns or wider)"],
        ["m", "the open commit's whole message, or the start of it"],
        ["w", "wrap code, or cut it at the edge"],
      ] as const;
    },
  });
}
