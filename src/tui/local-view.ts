// The Local branch page: one worktree's file tree, Diff and History, drawn from the read-only local
// git module and the poller's Local branch snapshots. It has no Overview, opens on All changes, and
// reuses the Item page's Diff and History with their own keys.

import { text, type Frame, type Key, type Rect } from "tui";

import type { LocalBranch } from "../local/index.ts";
import type { Poller } from "../poller/index.ts";
import { parseRepo } from "../repo-id.ts";
import { drawClosedTab, drawPane, splitPanes, titleLine, type TabTitle } from "./chrome.ts";
import { gChord } from "./chord.ts";
import { DIFF_TREE_WIDTH_SETTING, treeColumnsFor } from "./diff-view.ts";
import { paneLog } from "./encode.ts";
import { EVERYWHERE, type HelpEntry, type HelpSection, type Intent, type Screen, type ScreenDeps } from "./screen.ts";
import { historyBesideColumns, isWide } from "./wide-page.ts";

/** What the Local branch page says while the branch's snapshot or its files are being read. */
const LOADING = "loading…";

/** The two tabs the page draws. */
type Tab = "history" | "diff";

/** The poller methods the Local branch page reads: the shared ones plus the Local snapshot and the
 * open branch's fast loop. */
export interface LocalViewDeps extends Omit<ScreenDeps, "poller"> {
  poller: Pick<Poller, "status" | "refreshRepo" | "setOpenLocalBranch" | "localStatus" | "subscribeLocalChanges" | "refreshLocal">;
}

/** One Local branch's page, opened from Home later: the worktree's history, tree and Diff. */
export function openLocalBranch(deps: LocalViewDeps, repo: string, branchName: string): Screen {
  const repoId = parseRepo(repo)?.id ?? repo;
  const log = paneLog();
  const chord = gChord();
  /** The branch snapshot the page last had from the poller: a branch that becomes clean drops off
   * the poller's list, and the page keeps the last one it drew rather than forgetting where it is. */
  let known: LocalBranch | null = null;
  let tab: Tab = "diff";
  let columns = 0;
  let askedLocal = false;
  let stopped = false;

  /** The branch's current snapshot from the poller, else the last one the page held. */
  const findBranch = (): LocalBranch | null => {
    const status = deps.poller.localStatus().find((each) => each.repo === repoId);
    const found = status?.branches.find((each) => each.branch === branchName);
    if (found !== undefined) known = found;
    return known;
  };

  deps.poller.setOpenLocalBranch({ repo: repoId, branch: branchName });
  const unsubscribe = deps.poller.subscribeLocalChanges((changed) => {
    if (stopped || changed !== repoId) return;
    deps.redraw();
  });

  const titleOf = (which: Tab): TabTitle => ({
    number: which === "history" ? "2" : "3",
    words: which === "history" ? "History" : "All changes",
  });

  const pageRect = (frame: Frame, body: Rect): Rect => ({
    x: frame.rect.x + 1,
    y: body.y,
    columns: Math.max(0, frame.rect.columns - 2),
    rows: body.rows,
  });

  const pageKeys = (wide: boolean): HelpSection => {
    const entries: HelpEntry[] = [
      ["2 3", "History / Diff"],
      ["gh gd", "History / Diff"],
    ];
    if (wide) entries.push(["tab", "switch between the Diff and the History"]);
    return { name: "Local branch page", entries };
  };

  const everywhere = (scroll: string, ends: string): readonly HelpEntry[] => [
    ["j k, ↑ ↓", scroll],
    ["d u, ctrl-d ctrl-u", "half a page"],
    ["gg / G", ends],
    ["/", "open Search"],
    ["?", "this help (? or esc closes it)"],
    ["q esc", "back"],
    ["ctrl-c", "quit"],
  ];

  const diffHelp = (wide: boolean): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move in the tree, scroll the diff", "first / last row or line") },
    pageKeys(wide),
  ];

  const historyHelp = (wide: boolean): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move between entries", "first / last entry") },
    pageKeys(wide),
  ];

  /** Draws the page and returns no corner: the data is the local clone, not a GitHub read. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    log.clear();
    columns = body.columns;
    if (findBranch() === null && !askedLocal) {
      askedLocal = true;
      void deps.poller.refreshLocal();
    }
    const muted = styles.style(theme.muted);
    const rect = pageRect(frame, body);
    const wide = isWide(body.columns);
    const bottom = body.y + body.rows;

    const loading = (pane: Rect): void => {
      if (pane.rows <= 0) return;
      text(frame, pane.x, pane.y, LOADING, muted, pane);
      log.line(LOADING);
    };

    const folded = (line: Rect, which: Tab): void => {
      if (line.rows <= 0) return;
      drawClosedTab(frame, line, titleOf(which));
      log.open(which === "history" ? "hist" : "diff", line, { t: titleLine(titleOf(which)) });
    };

    const openTab = (which: Tab, box: Rect): void => {
      const title = titleOf(which);
      const border = titleLine(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open(which === "history" ? "hist" : "diff", box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title: border, hint: title.number, focused: tab === which }) : box;
      loading(inner);
    };

    if (!wide) {
      const tabs: readonly Tab[] = ["history", "diff"];
      const spot: Rect = {
        ...rect,
        y: rect.y + tabs.indexOf(tab),
        rows: Math.max(0, rect.rows - (tabs.length - 1)),
      };
      let line = rect.y;
      for (const which of tabs) {
        if (which === tab) {
          line = spot.y + spot.rows;
          continue;
        }
        if (line < bottom) folded({ x: rect.x, y: line, columns: rect.columns, rows: 1 }, which);
        line += 1;
      }
      openTab(tab, spot);
      return null;
    }

    const setting = deps.store.setting(DIFF_TREE_WIDTH_SETTING);
    const width = historyBesideColumns(rect.columns, (diff) => treeColumnsFor(diff, setting));
    const { first, second } = splitPanes(rect, [Math.max(0, rect.columns - 1 - width), -100]);
    openTab("diff", first);
    openTab("history", second);
    return null;
  }

  /** The page's keys: its two tabs and the `g` chords both panes share. */
  function key(input: Key, _frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    if (stopped) return false;

    const tabTo = (to: Tab): true => {
      tab = to;
      chord.forget();
      return true;
    };

    const answer = chord.feed(input);
    if (answer === "held" || answer === "gg") return true;
    if (answer === "second") {
      if (plain && input.text === "h") return tabTo("history");
      if (plain && input.text === "d") return tabTo("diff");
    }

    if (plain && input.text === "2") return tabTo("history");
    if (plain && input.text === "3") return tabTo("diff");
    if (input.name === "tab" && isWide(columns)) return tabTo(tab === "history" ? "diff" : "history");
    if (input.name === "tab") return true;
    return false;
  }

  return {
    breadcrumb: () => [repo, branchName],
    draw,
    key,
    hints: () => "",
    encode: () => ({
      stack: {
        s: "local",
        r: repo,
        b: branchName,
        ...(tab === "history" ? { tab: "history" } : {}),
      },
      panes: log.panes(),
    }),
    helpTitle: () => `Keys on the ${tab === "diff" ? "Diff" : "History"}`,
    help: () => (tab === "diff" ? diffHelp(isWide(columns)) : historyHelp(isWide(columns))),
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      deps.poller.setOpenLocalBranch(null);
    },
  };
}
