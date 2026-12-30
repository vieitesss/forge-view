// The Item page in the terminal: a header with the state, the flags and the Labels, the tabs over
// one body, and the Links or Labels list drawn over them. This module draws what a terminal can
// hold, and owns what the keys do to what is drawn. The chrome, the paging, the Markdown layout and
// the Link rows are every screen's, and live in the modules that own them; the History tab's body
// is history-tab.ts's, and the lists' are links-tab.ts's and labels-list.ts's.

import { text, truncate, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import {
  behindBase,
  GHOST_AUTHOR,
  type BranchUpdateResult,
  type ChangedFile,
  type GhTransport,
  type Item,
  type ItemDetail,
  type MergeState,
} from "../github/index.ts";
import { ago } from "../home.ts";
import type { Tone } from "../marks.ts";
import { BASE_ANCHOR, commentsOn, commentsOnCommit, notesOn, openNote, type DiffComment } from "../notes.ts";
import { pullRequestSubject } from "../repo-id.ts";
import type { Poller } from "../poller/index.ts";
import type { Store } from "../store/index.ts";
import {
  cornerText,
  coverPanes,
  drawClosedTab,
  drawPane,
  drawPaneMarks,
  drawRail,
  errorNotice,
  heldNotice,
  heldNoticeWords,
  noticeOf,
  paneTitleWords,
  type Notice,
  type TabbedTitle,
  type TabTitle,
} from "./chrome.ts";
import { COMPOSER_LINE, composerBox, drawComposer } from "./composer.ts";
import { gChord } from "./chord.ts";
import { diffOwns } from "./diff-keys.ts";
import {
  DIFF_HINTS,
  clickPatch,
  clickTree,
  jumpFiles,
  createDiffView,
  diffAnswer,
  diffSections,
  diffTop,
  drawDiffPanes,
  drawDiffTree,
  forgetDiff,
  placeBoxes,
  revealLine,
  type DiffView,
} from "./diff-view.ts";
import { boxesOf } from "./diff-notes.ts";
import { ALL_CHANGES, scopeKey, scopeWords, type DiffScope } from "./diff-scope.ts";
import { createCommitDiffs } from "./commit-diff.ts";
import { paneLog, type PaneRow, type PaneSink } from "./encode.ts";
import type { FloatingWindow } from "./floating-window.ts";
import {
  createHistoryTab,
  cursorEntry,
  drawHistory,
  historyCount,
  historyFooter,
  clickHistory,
  historyToTop,
  keyHistory,
  refreshHistory,
  type HistoryTab,
} from "./history-tab.ts";
import { wheelView } from "./follow.ts";
import { NF, stateAndFlags } from "./icons.ts";
import { drawLabelRow } from "./label-row.ts";
import { noteActions } from "./note-actions.ts";
import { createLabelsOverlay, type LabelsBox } from "./labels-list.ts";
import { createFileJump } from "./file-jump.ts";
import { createLinksOverlay, type LinksOverlay } from "./links-tab.ts";
import { markdownLines, type Lay } from "./markdown.ts";
import { palette, type Palette } from "./palette.ts";
import { drawMarkdownBody, keyScrollBody, wheelScrollBody } from "./scroll-body.ts";
import type { HelpEntry, HelpSection, Intent, PaneIntent, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE, everywhere } from "./screen.ts";
import { createWideColumn, MOUSE_HELP, pageRect } from "./wide-page.ts";
import { keepWrap, wrapOf } from "./wrap.ts";

/** What the footer says while `U`'s question waits: it holds the page, so it says the whole footer
 * and the app adds nothing to it. */
const CONFIRM_LINE = "Update branch? y/n";

/** What the footer says to a `U` that arrived while the branch write it asked for still runs. */
const UPDATING_LINE = "Update already running";

/** What the footer says to a `U` on an Item GitHub would not write a branch for: the key is never
 * silent, and each reason is the one that holds for it. */
const noBranchWrite = (item: Pick<Item, "kind" | "state">, merge: MergeState | null): string => {
  if (item.kind !== "pr") return "only a pull request has a branch";
  if (item.state === "MERGED") return "pull request is merged";
  if (item.state === "CLOSED") return "pull request is closed";
  // A detail cached before the merge state was fetched has none: nothing says where it stands.
  if (merge === null) return "merge state not loaded yet";
  if (merge.mergeable === "CONFLICTING") return "the branch conflicts with its base";
  if (!merge.viewerCanUpdateBranch) return "you cannot update this branch";
  return "branch is up to date with its base";
};

/** The footer of an Item GitHub says is not there: the body says what is missing, and only the keys
 * that still act on it are offered. An Item page always sits over Home, so its way out is `q back`. */
const MISSING_KEYS = "R reload · ? help · q back";

/** What the page says when the repository is outside the Allowlist, and when the Item is not there. */
export const NOT_TRACKED = "not tracked";
const NOT_FOUND = "not found";

/** What a region says while the Item's own read, which only it needs, is in flight. */
const LOADING = "loading…";

/** The keys the page keeps on every tab: the tabs themselves, the two lists and the branch write.
 * The Diff and the History list these under the rest. */
const tabKeys = (issue: boolean): readonly HelpEntry[] => [
  [
    issue ? "1 2" : "1 2 3 4",
    issue ? "right pane 1, left pane 2" : "right pane 1/3, left pane 2/4",
  ],
  ["go gh gd gf", "the same panes"],
  ...(issue ? [] : ([[";", "as gf, then type a file name's start to jump to it"]] as const)),
  ["L t", "the Links and Labels lists"],
  ["U", "update the branch when it is behind its base"],
];

/** `tab` on the page's own panes: it walks the drawn panes, skipping the hidden ones. */
const tabPanes = (issue: boolean): HelpEntry => [
  "tab / shift+tab",
  issue ? "switch between the right pane and History" : "switch between History, Files and the right pane",
];

/** The History pane's own key: it hides or shows History in the left column, and the store remembers. */
const HISTORY_PANE: HelpEntry = ["H", "show or hide the History pane (remembered)"];

/** The Files pane's own key: it hides or shows the pane, and the store remembers. */
const FILES_PANE: HelpEntry = ["F", "show or hide the Files pane (remembered)"];

/** The left column's width keys, offered only while the column shows a pane or a fold: the rail has
 * no divider. */
const COLUMN_WIDTH: HelpEntry = ["< > =", "narrow, widen or reset the left column"];

/** The page's own keys on a pane: the tabs themselves, `tab` across the drawn panes, `H`/`F` and
 * the column width while the column shows, and that pane's other keys. */
const pageKeys = (issue: boolean, column: boolean, rest: readonly HelpEntry[]): readonly HelpEntry[] => [
  ...tabKeys(issue),
  tabPanes(issue),
  HISTORY_PANE,
  ...(issue ? [] : [FILES_PANE]),
  ...(column ? [COLUMN_WIDTH, ...MOUSE_HELP] : []),
  ...rest,
];

/** The keys, and what each does on the Overview: the ones every tab answers, then the tabs, the left
 * column and the keys the body's own links answer. */
const overviewHelp = (issue: boolean, column: boolean): readonly HelpSection[] => [
  { name: EVERYWHERE, entries: everywhere("scroll the body", "first line / last line", { reload: "reload this Item from GitHub" }) },
  {
    name: "Item page",
    entries: pageKeys(issue, column, [
      ["w", "wrap the code's long lines, or cut them at the pane's edge"],
      ["← →", "step the code sideways, with wrapping off"],
      ["p", "pin or unpin the Issue"],
      ["o", "open on GitHub"],
      ["y", "copy the link"],
    ]),
  },
];

/** The Diff's overlay: the keys every tab answers, the page's own, then every key the Diff answers. */
const diffHelp = (issue: boolean, column: boolean): readonly HelpSection[] => [
  {
    name: EVERYWHERE,
    entries: everywhere("move in the tree, scroll the diff", "first / last row or line", { back: "q esc", reload: "reload this Item from GitHub" }),
  },
  { name: "Item page", entries: pageKeys(issue, column, []) },
  ...diffSections(column),
];

/** The History's overlay: the keys every tab answers, the page's own, then every key the list does. */
const historyHelp = (issue: boolean, column: boolean): readonly HelpSection[] => [
  {
    name: EVERYWHERE,
    entries: everywhere("move between entries", "first / last entry", { back: "q esc", reload: "reload this Item from GitHub" }),
  },
  {
    name: "Item page",
    entries: pageKeys(issue, column, [["p", "pin or unpin the Issue"]]),
  },
  {
    name: "History",
    entries: [
      ["enter", "show All changes, or the commit, in the Diff"],
      ["space", "fold or unfold the entry (a commit and All changes are one line)"],
      ["h l", "fold / unfold the entry"],
      ["gd", "a thread: its line in the Diff"],
      ["o / y", "open / copy the entry on GitHub"],
    ],
  },
];

/** The keys an Item GitHub says is not there answers: what its footer offers, and nothing that needs
 * a body the page does not have. */
const MISSING_HELP: readonly HelpSection[] = [
  {
    name: EVERYWHERE,
    entries: [
      ["R", "reload this Item from GitHub"],
      ["/", "open Search"],
      ["?", "this help (? or esc closes it)"],
      ["q h esc", "back"],
      ["ctrl-c", "quit"],
    ],
  },
];

type Tab = "overview" | "history" | "diff";
/** A pane titled on the page: the three tabs and the Files pane. */
type PaneTab = Tab | "files";

const TAB_LABEL: Record<PaneTab, string> = { overview: "Overview", history: "History", diff: "Diff", files: "Files" };
const TAB_NUMBER: Record<PaneTab, string> = { overview: "1", history: "2", diff: "3", files: "4" };

/** The name a tab's pane goes by in a Debug comment's file: the Overview is `over`, the History `hist`,
 * and a tab folded to its title line is the same pane with no body. */
const PANE_NAME: Record<PaneTab, string> = { overview: "over", history: "hist", diff: "diff", files: "tree" };

/** Whether the History pane shows in the left column: `shown` or `hidden`. */
export const ITEM_HISTORY_SETTING = "tui.item.history";

/** What the header says about a PR's base branch: its octicon and the colour it is drawn in — the
 * terminal's own text colour for a branch to update, red for a conflict — and the words beside it. */
interface Note {
  glyph: string;
  ink: Tone | null;
  word: string;
  tone: Tone;
}

/** One part of the header's flags row: the octicon a mark carries, or none for the words alone. */
interface Part {
  glyph: string | null;
  ink: Tone | null;
  word: string;
  tone: Tone;
}

/** What every screen needs, plus the branch write this page's `U` makes. */
export interface ItemDeps extends ScreenDeps {
  /** The poller, with the per-Item refresh this page asks for on its first draw and on `R`. */
  poller: Pick<Poller, "status" | "refreshItem" | "refreshRepo">;
  /** Merges the PR's base branch into it: GitHub's Update branch. */
  updateBranch: (repo: string, number: number) => Promise<BranchUpdateResult>;
  /** GitHub's transport for one commit's changed files, when the page is asked for a commit's Diff;
   * tests hand in a fake and the app hands in its own. */
  githubTransport?: GhTransport;
}

/** What the header says about the base branch: a conflict a person resolves, or a branch to bring up to date. */
const noteOf = (item: Item, merge: MergeState | null): Note | null => {
  if (item.kind !== "pr" || item.state !== "OPEN" || merge === null) return null;
  if (merge.mergeable === "CONFLICTING") return { glyph: NF.alert, ink: "bad", word: "conflicts with base", tone: "bad" };
  return behindBase(item, merge) ? { glyph: NF.sync, ink: null, word: "behind base", tone: "muted" } : null;
};

/**
 * The Item page: `repo#number` as one screen of the stack. It shows the cached detail at once and
 * asks GitHub for a fresher one, so a cold Item fills in on its own.
 */
export function itemScreen(deps: ItemDeps, repo: string, number: number): Screen {
  const state = {
    /** Whether the right column shows the Overview or the Diff. */
    right: "overview" as "overview" | "diff",
    /** Which changes the Diff shows: the whole pull request, or one commit. */
    scope: ALL_CHANGES as DiffScope,
    /** The Overview body's first line on screen, and how far it can go. */
    top: 0,
    max: 0,
    /** How many rows of the body `d` or `u` move through: half of what shows, at least one. */
    page: 5,
    /** Whether `U`'s question waits for its answer. */
    confirming: false,
    /** Work still in flight, said in the footer until the next key; timed notices are the app's. */
    notice: null as Notice | null,
    /** Whether a reload is in flight: the corner says so until it lands. */
    reloading: false,
    /** Whether `U`'s branch write is in flight: a second one would write the same branch twice. */
    updating: false,
    /** What the page knows about an Item that will not arrive: the word it draws, or null while one may. */
    missing: null as string | null,
    /** A `g` that a second key makes `gg` or a tab chord. */
    chord: gChord(),
    /** Whether the Overview wraps its preformatted lines: the store's, until `w` turns it the other
     * way. With it off each code line is one row, cut at the pane's edge. */
    wrap: wrapOf(deps.store),
    /** How far the Overview's code is stepped sideways with wrapping off: the columns before it, and
     * how far it can go, as the last draw found it. A wrapped body has nothing off to the side. */
    left: 0,
    leftmost: 0,
  };
  /** Hands a timed notice to the app, dropping the held footer line it replaces. */
  const emitNotice = (notice: Notice): void => {
    state.notice = null;
    deps.emitNotice?.(notice);
  };
  /** Whether the first draw has already asked the poller for this Item. */
  let asked = false;
  /** The Diff's view of this PR, built once: switching tabs and coming back keeps its scroll, its
   * folds and its focus. */
  let diffView: DiffView | null = null;
  /** The detail the view was built from, and what that detail said, so a draw that changes nothing
   * rebuilds nothing. */
  let diffFrom: ItemDetail | null = null;
  let diffStamp = "";
  /** The store's revision when the view's boxes were read (`Store.revision`): a Note or a reply another
   * caller wrote moves it, so the next draw reads the boxes again. */
  let boxesRevision = "";

  const detailNow = (): ItemDetail | null => deps.store.getItem(repo, number)?.value ?? null;
  /** The Item the page draws: the detail's once it lands, else the one the repository's listing
   * carries, which holds the header and the Overview's body. Null when the listing has it not. */
  const itemNow = (): Item | null => detailNow()?.item ?? deps.store.itemSummary(repo, number);
  const hasDiff = (): boolean => itemNow()?.kind === "pr";
  /** Whether the Allowlist holds this repository: one outside it is never fetched. */
  const isTracked = (): boolean => deps.store.trackedRepositories().includes(repo);

  /** The page's commit reads: the cache, the reads in flight and the error each left behind. */
  const commitDiffs = createCommitDiffs({
    store: deps.store,
    repo,
    githubTransport: deps.githubTransport,
    clock: deps.clock,
    redraw: deps.redraw,
    emitNotice,
  });

  /** What the Diff's view was built from: the scope, the files it shows and the commit the links
   * point at. A refresh that says the same thing reuses the view, scroll and all. */
  const stampOf = (detail: ItemDetail, files: readonly ChangedFile[]): string => {
    const commit = state.scope.kind === "commit" ? state.scope.commit.oid : (detail.commits.at(-1)?.oid ?? "");
    const parent = state.scope.kind === "commit" ? (commitDiffs.read(state.scope.commit)?.parent ?? "") : "";
    const listed = files.map((file) => `${file.path}\u0000${file.additions}\u0000${file.deletions}\u0000${file.patch ?? ""}`);
    return `${scopeKey(state.scope)}\u0000${commit}\u0000${parent}\u0000${listed.join("\u0001")}`;
  };

  /** The files the scope's Diff shows: the pull request's own, or the commit's as the cache holds
   * them. Null while a commit's files have not arrived, or when they could not. */
  const scopeFilesOf = (detail: ItemDetail): readonly ChangedFile[] | null =>
    state.scope.kind === "commit" ? (commitDiffs.read(state.scope.commit)?.files ?? null) : detail.files;

  /** The left column's owner: width, visibility, focus and the shared pane keys. */
  const column = createWideColumn({
    store: deps.store,
    historySetting: ITEM_HISTORY_SETTING,
    hasFiles: () => hasDiff(),
    diffView: () => diffView,
    forgetChord: () => state.chord.forget(),
  });

  const diffNotes = noteActions(deps.store, pullRequestSubject(repo, number), isTracked);

  /** `;` over Files: the tree it searches is the one the Diff draws. */
  const jump = createFileJump({
    column,
    files: () => {
      const detail = detailNow();
      if (detail?.item.kind !== "pr") return null;
      const files = scopeFilesOf(detail);
      const view = files === null ? diffView : diffFor(detail, files);
      return view === null ? null : jumpFiles(view);
    },
  });

  /**
   * The Diff's view of the scope's files, on the store's settings: a refresh that rebuilds it opens
   * with the owner's last choices, made on this page or on another. A commit's view is built by the
   * commit module.
   */
  function diffFor(detail: ItemDetail, files: readonly ChangedFile[]): DiffView {
    const commit = state.scope.kind === "commit" ? state.scope.commit : null;
    const parent = commit === null ? null : (commitDiffs.read(commit)?.parent ?? null);
    // The boxes are the store's Notes and the GitHub Comments the detail carries. The Notes are stamped
    // with the store's own revision, so a Note or a reply another caller wrote — this front end's or the
    // other's — is seen without placing them against the patch on every draw; the Comments come with the
    // detail object, which stands still until a refresh replaces it.
    const notes = deps.store.revision();
    // Every box this detail has, read once: the view keeps them until the store or the detail moves.
    const comments = (): DiffComment[] =>
      commit === null
        ? commentsOn(deps.store, repo, number, detail, true)
        : commentsOnCommit(deps.store, pullRequestSubject(repo, number), files, parent);
    const sameDetail = detail === diffFrom;
    const boxesMoved = !sameDetail || notes !== boxesRevision;
    const stamp = stampOf(detail, files);
    if (diffView !== null && stamp === diffStamp) {
      // The boxes change under the same view, so the cursor, the folds and the scroll stay put.
      if (boxesMoved) {
        placeBoxes(diffView, boxesOf(comments()));
        boxesRevision = notes;
      }
      diffFrom = detail;
      return diffView;
    }
    if (commit !== null) {
      // The scope's files came from this commit's read, so its view is built.
      diffView = commitDiffs.view(commit, { comments: comments(), notes: diffNotes })!;
    } else {
      diffView = createDiffView(state.scope, files, {
        settings: deps.store,
        repo: detail.item.repo,
        // The pull request's links point at its head, and its Notes anchor there; its old side is the base.
        commit: detail.commits.at(-1)?.oid ?? null,
        comments: comments(),
        head: detail.headRefOid ?? detail.commits.at(-1)?.oid ?? null,
        oldAnchor: BASE_ANCHOR,
        notes: diffNotes,
      });
    }
    diffStamp = stamp;
    boxesRevision = notes;
    diffFrom = detail;
    return diffView;
  }

  /** What the store keeps of the wrap: on or off, for the next Item and the next start. */
  const rememberWrap = (wrap: boolean): void => keepWrap(deps.store, wrap);

  /** Whether the composer over the Diff holds the page: it takes every key while it is open, so the
   * footer and `?` say its keys and nothing else's. */
  const composing = (): boolean => diffView !== null && diffView.composer !== null;

  /** What the footer says this page's keys do: only the tabs the Item has, the column's width keys
   * only while it shows, `U` only where it writes a branch behind its base, and how many Links the
   * page lists. The footer follows the pane with the keys. */
  const keysLine = (): string => {
    const detail = detailNow();
    const item = itemNow();
    if (column.focus === "history") return historyFooter();
    if (column.focus === "files") return DIFF_HINTS;
    if (state.right === "diff" && item?.kind === "pr") return DIFF_HINTS;
    const tabs = item?.kind === "pr" ? "1/2/3/4" : "1/2";
    const parts = [`${tabs} panes`, "tab focus", "H history", ...(item?.kind === "pr" ? ["F files"] : []), "j k scroll"];
    if (column.columnShown()) parts.push("< > = width");
    parts.push("w wrap");
    parts.push(`L Links (${item ? links.count(item) : 0})`);
    const labelCount = item?.labels.length ?? 0;
    if (labelCount > 0) parts.push(`t Labels (${labelCount})`);
    if (item !== null && behindBase(item, detail?.merge ?? null)) parts.push("U update branch");
    return parts.join(" · ");
  };

  /** Asks GitHub for this Item; `listing` adds the repository listing `R` reloads. */
  async function refresh(force: boolean, listing: boolean): Promise<void> {
    state.reloading = true;
    // A retry of an Item that did not arrive: the body says loading until the answer lands.
    state.missing = null;
    deps.redraw();
    const known = detailNow()?.item.kind ?? deps.store.itemSummary(repo, number)?.kind;
    // The kind is unknown for an Item never listed: try a PR, then an issue.
    for (const kind of known ? [known] : (["pr", "issue"] as const)) {
      await deps.poller.refreshItem(repo, kind, number, force ? { force: true } : undefined);
      if (deps.store.getItem(repo, number)) break;
    }
    if (listing) await deps.poller.refreshRepo(repo);
    // A tracked repository whose fetch came back with nothing, and no rate limit to blame, has
    // no such Item: the page says so instead of waiting for one that will never arrive.
    const waiting = deps.poller.status().backedOffUntil !== null;
    state.missing = isTracked() && !waiting && deps.store.getItem(repo, number) === null ? NOT_FOUND : null;
    state.reloading = false;
    deps.redraw();
  }

  /** `U`'s answer: GitHub's Update branch, and its result in the footer. */
  async function update(item: Item): Promise<void> {
    state.updating = true;
    let result: BranchUpdateResult;
    try {
      result = await deps.updateBranch(item.repo, item.number);
    } catch (error) {
      result = { status: "error", message: error instanceof Error ? error.message : String(error) };
    }
    state.updating = false;
    emitNotice(result.status === "updated" ? noticeOf(deps.clock, "Branch updated") : errorNotice(deps.clock, result.message));
    deps.redraw();
  }

  /** Caches the Overview's Markdown laid out for this width, once per frame's styles. */
  const lay = markdownLines();

  /** What the last draw put on screen, as a Debug comment's file writes it: the header, the tabs' panes
   * and the Links or Labels list over them, recorded as they were drawn. */
  const log = paneLog();

  /** The History's bodies on the panel, in a lay of its own: a laid-out Markdown keeps the styles it
   * was made with, and the panel's colour is one of them, so each palette gets a fresh one. */
  let panels: { scheme: Palette; lay: Lay } | null = null;
  const panelLay = (): Lay => {
    if (panels?.scheme !== palette()) panels = { scheme: palette(), lay: markdownLines() };
    return panels.lay;
  };

  /** The History tab: what it keeps between draws, between refreshes and between tabs. */
  const historyTab = createHistoryTab();

  /** The Links list `L` opens over the page. */
  const links = createLinksOverlay({
    store: deps.store,
    open: deps.open,
    item: (repo, number) => itemScreen(deps, repo, number),
  });

  /** The Labels list `t` opens over the page. */
  const labels = createLabelsOverlay();

  /**
   * The History tab's entries for this detail: the adapter that carries the cursor onto the entry it
   * was on, and the folds and the scroll with it. A page with no detail yet leaves the tab as it
   * stands, and lists nothing.
   */
  const historyFor = (detail: ItemDetail | null): HistoryTab => {
    historyTab.activeKey = scopeKey(state.scope);
    return detail === null ? historyTab : refreshHistory(historyTab, detail, detail.item.kind === "pr");
  };

  /** Picks what the Diff shows and, from the History, opens it: All changes or the commit's own files.
   * A commit already cached draws at once; one not yet read says the page is loading while the read
   * asks. `enter` on the same commit again asks through `commitFiles` only when it fetched nothing
   * (an error), and otherwise finds the cache. */
  const chooseScope = (next: DiffScope, open: boolean): true => {
    const openDiff = (): void => {
      // The page shows the right pane; when the Diff is already there, the keys stay on the History
      // so the owner can pick the next commit without leaving the list.
      if (state.right === "diff") return;
      state.right = "diff";
      column.setFocus("diff");
      state.chord.forget();
    };
    state.scope = next;
    historyTab.activeKey = scopeKey(next);
    if (next.kind === "commit") {
      commitDiffs.show(next.commit);
      if (open) openDiff();
      commitDiffs.ask(next.commit);
      return true;
    }
    // All changes has no read to wait for: the detail already carries its files, and its view comes
    // back from the cache on the next draw.
    commitDiffs.show(null);
    if (open) openDiff();
    return true;
  };

  /** The header: the state and the ref, the title, then the flags, the base-branch note and the Links.
   * It draws from the Item alone, so a page the listing carries draws all of it before its detail. */
  function drawHead(frame: Frame, rect: Rect, item: Item, detail: ItemDetail | null, links: number, now: number, y: number, bottom: number, log: PaneSink): number {
    const { styles, theme } = frame;
    const { tone } = palette();
    const muted = styles.style(theme.muted);
    const row = (at: number): Rect => ({ x: rect.x, y: at, columns: rect.columns, rows: 1 });
    const { mark, flags } = stateAndFlags(deps.store, item);
    const ink = styles.style({ fg: tone[mark.tone] });
    const start = y;
    // The rows the header drew, as data: its lines are not a pane's, so the logger takes them once the
    // header turns out to take as many as it did.
    const said: PaneRow[] = [];
    const done = (at: number): number => {
      log.open("head", { x: rect.x, y: start, columns: rect.columns, rows: Math.max(0, at - start) });
      for (const line of said) log.line(line);
      return at;
    };

    text(frame, rect.x, y, mark.glyph, ink, row(y));
    text(frame, rect.x + 2, y, mark.word, styles.style({ fg: tone[mark.tone], bold: true }), row(y));
    const ref = `${item.repo}#${item.number}`;
    const refX = text(frame, rect.x + 2 + widthOf(mark.word) + 2, y, ref, muted, row(y));
    // Who opened it and when, at the right edge, when the ref leaves it room.
    const meta = `${item.author ?? GHOST_AUTHOR} · updated ${ago(item.updatedAt, now)}`;
    const metaX = rect.x + rect.columns - widthOf(meta);
    if (metaX > refX + 1) text(frame, metaX, y, meta, muted, row(y));
    said.push([`#${item.number}`, mark.word]);
    y += 1;

    for (const line of wrap(item.title, rect.columns)) {
      if (y >= bottom) return done(y);
      text(frame, rect.x, y, line, styles.style({ bold: true }), row(y));
      said.push(line);
      y += 1;
    }

    // The flags, in the order the sketch draws them: review, checks, Copilot; then what the base
    // branch says; then the Links. A listing's row carries the three flags too, so a page that opens
    // from one draws them before the detail lands, and follows a listing fetched after it.
    const parts: Part[] = flags.map((flag) => ({ ...flag, ink: flag.tone }));
    const note = noteOf(item, detail?.merge ?? null);
    if (note) parts.push(note);
    if (item.kind === "issue") {
      // An Issue says which Issue holds it and whether the owner pinned it, before its Links.
      const parent = item.links.find((at) => at.kind === "parent");
      if (parent) parts.push({ glyph: null, ink: null, word: `sub-issue of #${parent.number}`, tone: "muted" });
      if (deps.store.isPinned(item.repo, item.number)) parts.push({ glyph: null, ink: null, word: "pinned on Home", tone: "muted" });
    }
    if (links) parts.push({ glyph: null, ink: null, word: `${links} ${links === 1 ? "Link" : "Links"}`, tone: "muted" });
    if (!parts.length && !item.labels.length) return done(y);

    if (parts.length) {
      let x = rect.x;
      for (const [i, part] of parts.entries()) {
        if (i) x = text(frame, x, y, " · ", muted, row(y));
        // A glyph keeps a space before its word, as the Preview's flags row draws it.
        if (part.glyph) {
          text(frame, x, y, part.glyph, styles.style(part.ink ? { fg: tone[part.ink] } : {}), row(y));
          x += 2;
        }
        x = text(frame, x, y, truncate(part.word, Math.max(0, rect.x + rect.columns - x)), styles.style({ fg: tone[part.tone] }), row(y));
      }
      if (y < bottom) said.push(parts.map((part) => part.word).join(" · "));
      y += 1;
    }
    if (item.labels.length) {
      const words = drawLabelRow(frame, row(y), item.labels);
      if (y < bottom) said.push(words);
      y += 1;
    }
    return done(y);
  }

  /** Draws the page and says how old the Item on it is. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    const now = deps.clock();
    // A fresh picture every draw: the panes this frame puts on screen are what a Debug comment keeps.
    log.clear();
    // A repository outside the Allowlist is never fetched: the poller refuses it, so it is not asked.
    if (!asked && isTracked()) {
      asked = true;
      void refresh(false, false);
    }
    const cached = deps.store.getItem(repo, number);
    const detail = cached?.value ?? null;
    const muted = styles.style(theme.muted);
    // Mouse reporting follows the panes, so a drag the page left mid-air — a hidden column — never
    // gets the release it waits for: the drag ends with the panes, and a later drag with no press
    // since moves nothing.
    if (!column.columnShown()) column.forgetMouse();
    const rect: Rect = pageRect(frame, body);
    // An Item the page has said is not there has no age to report: the corner ages data, and there is none.
    const corner = state.missing ? null : cornerText(deps.poller.status(), cached?.fetchedAt ?? null, state.reloading, now);
    const item = itemNow();
    // A composer lives in the Diff pane: without an Item or the rows under its header there is no pane
    // to draw its box over, so it closes and takes no keys, as at any size too small for the box.
    const closeComposer = (): void => {
      if (diffView !== null) diffView.composer = null;
    };
    if (item === null) {
      closeComposer();
      jump.end();
      // An Item the page knows will not arrive says so, instead of waiting for one that never comes.
      const word = state.missing ?? (isTracked() ? LOADING : NOT_TRACKED);
      if (rect.rows > 0) text(frame, rect.x, rect.y, word, muted, rect);
      return corner;
    }

    const linkCount = links.count(item);
    const bottom = body.y + body.rows;
    const y = drawHead(frame, rect, item, detail, linkCount, now, rect.y, bottom, log);
    // One blank row under the header, then the page's two columns: the left column's panes and the
    // right pane beside them. Two rows are all the page needs before its body.
    if (y + 1 >= bottom) {
      closeComposer();
      jump.end();
      return corner;
    }

    const content: Rect = { x: rect.x, y: y + 1, columns: rect.columns, rows: Math.max(0, bottom - y - 1) };
    // A pane the detail fills, and the page has not read yet, says in its own region that it waits.
    const loading = (pane: Rect): void => {
      if (pane.rows <= 0) return;
      text(frame, pane.x, pane.y, LOADING, muted, pane);
      log.line(LOADING);
    };

    // A tab's title, as its open pane's border and the closed line in its place both carry it: the
    // number that opens it, and the label with what waits in it — the History's entries, the Notes
    // still open on the Diff, which the Store holds.
    const openNotes = item.kind === "pr" ? notesOn(deps.store, repo, number).filter(openNote).length : 0;
    const titleOf = (tab: PaneTab): TabTitle => ({
      number: TAB_NUMBER[tab],
      words: tab === "diff" ? scopeWords(state.scope, tabLabel(tab, detail, openNotes)) : tabLabel(tab, detail, openNotes),
    });
    // A closed tab folds to its title on one muted line, in the rows its pane would have taken: its
    // pane in the file is that one line, titled with what it draws there.
    const folded = (line: Rect, tab: PaneTab): void => {
      if (line.rows <= 0) return;
      drawClosedTab(frame, line, titleOf(tab));
      log.open(PANE_NAME[tab], line, { t: paneTitleWords(titleOf(tab)) });
    };
    /** The word a pane says while the Diff's files are not in the cache yet. */
    const diffUnready = (): string => {
      const commit = state.scope.kind === "commit" ? state.scope.commit : null;
      const failed = commit === null ? null : commitDiffs.errorOf(commit);
      return failed !== null ? `could not load commit: ${failed}` : !isTracked() ? `could not load commit: ${repo} is ${NOT_TRACKED}` : LOADING;
    };
    /** Draws a box with a title and the one word it holds while its data is not there. */
    const openWordPane = (name: string, box: Rect, title: TabTitle | TabbedTitle, word: string, focused: boolean, hint: string): void => {
      const border = paneTitleWords(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open(name, box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title, hint, focused }) : box;
      if (inner.rows > 0 && inner.columns > 0) {
        text(frame, inner.x, inner.y, truncate(word, inner.columns), muted, inner);
        log.line(word);
      }
    };
    /** Draws a tab's body in the box it is given: the Overview's or the History's own pane, or the
     * Diff's two, which the Diff titles itself. The pane goes into the Debug comment as it is drawn —
     * the page says its box and its title, the tab's own module the rows that land in it. */
    const openTab = (
      box: Rect,
      opts:
        | {
            tab: "diff";
            focused: boolean;
            title: TabTitle | TabbedTitle;
            diff: { area: Rect; tree: Rect | null; title: TabTitle | TabbedTitle };
          }
        | { tab: Exclude<Tab, "diff">; focused: boolean; title: TabTitle | TabbedTitle },
    ): void => {
      const { tab, focused, title } = opts;
      if (tab === "diff") {
        // A page with no detail yet has no Diff to draw: the box it takes says the page is waiting. The
        // Diff draws its own panes otherwise — the file list and the patch, or the Note being written
        // over them — and writes them to the comment itself.
        const { diff } = opts;
        const diffTitle = diff.title;
        if (detail === null) {
          openWordPane("diff", box, diffTitle, LOADING, focused, titleOf("diff").number);
          column.mousePane(box, { to: "diff" });
        } else if (box.rows > 0) {
          const files = scopeFilesOf(detail);
          if (files === null) {
            openWordPane("diff", box, diffTitle, diffUnready(), focused, titleOf("diff").number);
            column.mousePane(box, { to: "diff" });
            return;
          }
          const view = diffFor(detail, files);
          if (column.focus === "files") view.focus = "tree";
          else if (column.focus === "diff") view.focus = "diff";
          // The composer stands over the Diff pane and takes every key: the panes under it give up
          // the border that says the keys are theirs. A pane too small for the box closes it here,
          // before the footer offers keys that could not be typed in.
          const area = diff.area;
          const writing = view.composer === null ? null : composerBox(area);
          if (view.composer !== null && writing === null) view.composer = null;
          if (writing) coverPanes(frame);
          drawDiffPanes(frame, { area: diff.area, tree: diff.tree, patch: box, marks: jump.marks() }, view, theme, now, diffTitle, log, focused);
          column.mousePane(box, { to: "diff", wheel: (ticks) => wheelView(view.diff, ticks), click: (row) => clickPatch(view, row) });
          if (diff.tree !== null) column.mousePane(diff.tree, { to: "files", wheel: (ticks) => wheelView(view.tree, ticks), click: (row) => clickTree(view, row) });
          if (writing !== null && view.composer !== null) drawComposer(frame, writing, view.composer, "", log);
        }
        return;
      }
      // The tab's own pane, its title on the box's top border: the pane the keys are in says so with a
      // heavy border, and the box says how far it is scrolled in its own borders — the lines above it
      // in the top one, the ones below it in the bottom one. A box narrower or shorter than two cells
      // of its own has no room for a body: there the body takes the rows with no border to eat them.
      const border = paneTitleWords(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open(PANE_NAME[tab], box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title, hint: titleOf(tab).number, focused }) : box;
      if (tab === "overview") {
        drawMarkdownBody(state, frame, inner, item.body, lay, log);
        column.mousePane(box, { to: "diff", wheel: (ticks) => wheelScrollBody(state, ticks) });
        if (roomy) drawPaneMarks(frame, box, { title: border, above: state.top, below: state.max - state.top });
        return;
      }
      // The History draws in the whole pane: its ages and its bands reach the pane's edge, and its
      // prose keeps the readable measure `drawHistory` caps it to. Only the pane with the keys bands
      // its cursor: the Overview may be open beside it, and only one row may look selected.
      if (detail === null) {
        loading(inner);
        column.mousePane(box, { to: "history" });
      } else {
        const tab = historyFor(detail);
        const marks = drawHistory(tab, frame, inner, focused, now, panelLay(), log);
        column.mousePane(box, { to: "history", wheel: (ticks) => wheelView(tab, ticks), click: (row) => clickHistory(tab, row) });
        if (roomy) drawPaneMarks(frame, box, { title: border, ...marks });
      }
    };
    /** Draws the Files pane alone, beside an Overview: the tree when the detail has files, or the
     * word a loading or failed read leaves in its place. */
    const openFiles = (box: Rect, title: TabTitle, focused: boolean): void => {
      const files = detail === null ? null : scopeFilesOf(detail);
      if (detail === null || files === null) column.mousePane(box, { to: "files" });
      if (detail === null) {
        openWordPane("tree", box, title, LOADING, focused, titleOf("files").number);
        return;
      }
      if (files === null) {
        openWordPane("tree", box, title, diffUnready(), focused, titleOf("files").number);
        return;
      }
      const view = diffFor(detail, files);
      if (focused) view.focus = "tree";
      drawDiffTree(frame, box, view, log, focused, undefined, jump.marks());
      column.mousePane(box, { to: "files", wheel: (ticks) => wheelView(view.tree, ticks), click: (row) => clickTree(view, row) });
    };

    if (item.kind !== "pr" && state.right === "diff") state.right = "overview";
    column.settleFocus(item.kind === "pr");
    jump.sync();

    // The box stands inside the page's body, as the Preview's box stands inside its own: on the row
    // under the title its top border carries, which is the first row it may clear. The overlay insets
    // the pane it is handed by its border and caps the box at its foot, so hand it that box with one
    // row around it and its foot at the page's body end.
    const over: Rect = { ...content, y: content.y + 1, rows: Math.max(0, content.rows - 1) };
    const pane: Rect = { x: over.x - 1, y: over.y - 1, columns: over.columns + 2, rows: Math.max(0, bottom - over.y + 2) };
    const boxed = links.box(frame, pane, detail?.item ?? null);
    const labelsBoxed = labels.box(frame, pane, item);
    // The left column holds History and Files, the right pane holds the Overview or the Diff. A hidden
    // pane folds to its title line in its own place, and both hidden become the rail. The right pane
    // names both of its tabs and shows the one it draws.
    column.forgetPanes();
    const layout = column.columnOf(content);
    const { historyFolded, filesFolded } = layout;
    const rightTitle: TabTitle | TabbedTitle =
      item.kind === "pr"
        ? {
            tabs: [
              { title: titleOf("overview"), shown: state.right === "overview" },
              { title: titleOf("diff"), shown: state.right === "diff" },
            ],
          }
        : titleOf("overview");
    // The composer covers every pane on the left too, so mark them covered before any is drawn.
    if (state.right === "diff" && item.kind === "pr" && detail !== null) {
      const files = scopeFilesOf(detail);
      if (files !== null) {
        const view = diffFor(detail, files);
        const writing = view.composer === null ? null : composerBox(layout.right);
        if (view.composer !== null && writing === null) view.composer = null;
        if (writing) coverPanes(frame);
      }
    }
    if (layout.rail !== null) drawRail(frame, layout.rail, item.kind === "pr" ? ["H", "F"] : ["H"]);
    if (layout.history !== null) {
      if (historyFolded) folded(layout.history, "history");
      else openTab(layout.history, { tab: "history", focused: column.focus === "history", title: titleOf("history") });
    }
    if (layout.files !== null) {
      if (filesFolded) folded(layout.files, "files");
      else if (state.right !== "diff") openFiles(layout.files, titleOf("files"), column.focus === "files");
    }
    if (state.right === "diff" && item.kind === "pr") {
      openTab(layout.right, {
        tab: "diff",
        focused: column.focus === "diff" || column.focus === "files",
        title: rightTitle,
        diff: { area: layout.right, tree: filesFolded ? null : layout.files, title: rightTitle },
      });
    } else {
      openTab(layout.right, { tab: "overview", focused: column.focus === "diff", title: rightTitle });
    }

    links.draw(frame, boxed, log);
    labels.draw(frame, labelsBoxed, log);
    return corner;
  }

  /** The pane's answer as the page's: `o` opens the cursor's thing on GitHub, `y` copies it the way
   * the Overview's `y` copies the Item's link, and `enter` on a Link puts its Item on the stack. The
   * Diff, the History and the Links list all answer so. */
  function paneAnswer(answer: boolean | PaneIntent, frame: Frame): boolean | Intent {
    if (typeof answer === "boolean") return answer;
    if (answer.kind === "scope") {
      if (!hasDiff()) return true;
      return chooseScope(answer.scope, true);
    }
    if (answer.kind === "push") return { kind: "push", screen: itemScreen(deps, answer.repo, answer.number) };
    if (answer.kind === "open") {
      deps.open(answer.url);
      return true;
    }
    if (answer.kind === "copied") {
      frame.copy(answer.url);
      return { kind: "copied", url: answer.url };
    }
    return true;
  }

  /** The Diff's answer as the page's, with what a write said handed to the app's notice: the Diff
   * forgets it as the page takes it. */
  function answerDiff(view: DiffView, input: Key, frame: Frame): boolean | Intent {
    return diffAnswer(view, input, frame, { clock: deps.clock, notice: emitNotice, answer: paneAnswer });
  }

  /** Takes the Diff to the file and the line the thread under the History's cursor hangs on. */
  function revealThread(detail: ItemDetail): void {
    const entry = cursorEntry(historyFor(detail));
    const first = entry?.kind === "thread" ? entry.thread.comments[0] : null;
    const files = scopeFilesOf(detail);
    if (first?.path && files !== null) revealLine(diffFor(detail, files), first.path, first.line ?? 0);
  }

  /** What the page's own actions act on this key: the Item the page has, the Links it lists, and
   * what the page and the store do for `o`, `y`, `p` and `R`. */
  const pageActions = (detail: ItemDetail | null): PageActions => ({
    detail,
    item: itemNow(),
    state,
    links,
    labels,
    pins: deps.store,
    open: deps.open,
    redraw: deps.redraw,
    clock: deps.clock,
    emitNotice,
    refresh: () => void refresh(true, true),
  });

  /** Applies the page's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const alone = input.alone;
    const detail = detailNow();
    const item = itemNow();
    // A held footer line is the last thing done: any key moves past it; the app clears its timed
    // notice.
    state.notice = null;

    // An open File jump takes the page's keys; the one it hands back is answered as any other.
    if (jump.isOpen()) {
      const answer = jump.key(input);
      if (answer !== "page") return answer === "taken";
    }

    // The composer over the Diff holds every key while it is open, the page's `g` chord and its tab
    // numbers included, so nothing typed into a Note's body moves the page under it. It is held here
    // rather than in the Diff's tab below because those keys are the page's — and because the box
    // outlives the Item: a repository untracked under an open box still answers `ctrl+s`, and the
    // refusal it earns closes the box and says why.
    if (composing() && diffView !== null) return answerDiff(diffView, input, frame);

    // `U`'s question holds every key: `y` writes the branch, and anything else cancels.
    if (state.confirming) {
      state.confirming = false;
      if (detail && plain && alone && input.text === "y") void update(detail.item);
      return true;
    }
    // A pending Note delete holds the patch: the page's tabs and chords cancel the question through the
    // Diff instead of leaving it behind.
    if (detail?.item.kind === "pr" && diffView !== null && diffView.deleting !== null) {
      const files = scopeFilesOf(detail);
      if (files !== null) return answerDiff(diffFor(detail, files), input, frame);
    }
    // The lists hold the page while they are open: their own keys first, and the Links list also
    // `o` and `y` on the Link the keys are on, as they answer on Home's list. The Labels list needs
    // only the Item, so it holds the page before the detail lands too.
    if (links.isOpen() && detail) return links.key(input, frame, detail.item);
    if (labels.isOpen() && item) return labels.key(input, frame, item);
    if (input.name === "mouse") {
      const answer = column.mouseKey(input, frame);
      return typeof answer === "boolean" ? answer : key(answer, frame);
    }
    column.settleFocus(detail?.item.kind === "pr");
    /** Switches the page's right pane and puts the keys there. */
    const rightTo = (to: "overview" | "diff"): true => {
      if (to === "diff" && !hasDiff()) return true;
      state.right = to;
      column.setFocus("diff");
      state.chord.forget();
      forgetDiff(diffView);
      return true;
    };
    // A held `g` waits for its chord; anything else forgets it. The page keeps the one `g` state:
    // its second press is `gg`, which the page answers for the tab it is on.
    const chord = state.chord.feed(input);
    if (chord === "held") {
      // The page holds this `g`, so the Diff hears nothing of it: `z g space` folds.
      forgetDiff(diffView);
      return true;
    }
    if (chord === "gg") {
      if (column.focus === "history" && detail) {
        historyToTop(historyFor(detail));
        return true;
      }
      if (detail?.item.kind === "pr" && (column.focus === "files" || (column.focus === "diff" && state.right === "diff"))) {
        const files = scopeFilesOf(detail);
        return files === null ? true : diffTop(diffFor(detail, files));
      }
      state.top = 0;
      return true;
    }
    if (chord === "second") {
      if (plain && input.text === "o") return rightTo("overview");
      if (plain && input.text === "h") return column.focusLeft("history");
      if (plain && input.text === "d") {
        if (!hasDiff()) return true;
        // A thread's `gd` goes further than the tab: the file unfolded, at the line it hangs on.
        if (column.focus === "history" && detail) revealThread(detail);
        return rightTo("diff");
      }
      if (plain && input.text === "f") return column.focusLeft("files");
    }

    if (plain && input.text === "1") return rightTo("overview");
    if (plain && input.text === "2") return column.focusLeft("history");
    if (plain && input.text === "3") return hasDiff() ? rightTo("diff") : true;
    if (plain && input.text === "4") return column.focusLeft("files");
    if (plain && alone && input.text === ";") return jump.start();
    if (column.paneKey(input, frame)) return true;

    // `a` comes back to the whole pull request from a commit's Diff, whichever pane has the keys.
    const inDiff = detail?.item.kind === "pr" && (column.focus === "files" || (column.focus === "diff" && state.right === "diff"));
    if (inDiff && plain && alone && input.text === "a" && !(diffView !== null && diffView.deleting !== null)) {
      forgetDiff(diffView);
      if (diffView !== null) diffView.selection = null;
      return chooseScope(ALL_CHANGES, false);
    }

    if (column.focus === "history") {
      const answer = keyHistory(historyTab, input, detail);
      if (answer !== false) return paneAnswer(answer, frame);
    } else if (column.focus === "files") {
      if (detail?.item.kind === "pr") {
        const files = scopeFilesOf(detail);
        if (files !== null) {
          const view = diffFor(detail, files);
          view.focus = "tree";
          const answer = answerDiff(view, input, frame);
          // `enter`/`l` on a file moves the Diff's focus to its patch: the right pane shows the Diff
          // at that file and the keys are there; moving in the tree never switches panes.
          if (column.focus === "files" && (view.focus as PaneTab | "diff" | "tree") === "diff") {
            state.right = "diff";
            column.setFocus("diff");
            state.chord.forget();
          }
          if (answer !== false) return answer;
        } else if (diffOwns(input)) return true;
      }
    } else if (column.focus === "diff") {
      if (state.right === "diff" && detail?.item.kind === "pr") {
        const files = scopeFilesOf(detail);
        if (files !== null) {
          const answer = answerDiff(diffFor(detail, files), input, frame);
          if (answer !== false) return answer;
        }
        if (diffOwns(input)) return true;
      }
    }
    if (column.focus === "diff" && state.right === "overview" && keyScrollBody(state, input, rememberWrap)) return true;
    const pageAnswer = keyPage(input, frame, pageActions(detail));
    if (pageAnswer !== false) forgetDiff(diffView);
    return pageAnswer;
  }

  /** Which pane the keys are in, named as its tab. */
  const activeTab = (): PaneTab => {
    if (column.focus === "history") return "history";
    if (column.focus === "files") return "files";
    return state.right;
  };

  return {
    // The page names the repository it is in, since Home names none and a Link can leave it: the
    // bar says `owner/name#314`, and the app shortens it to `#314` under that repository's own view.
    breadcrumb: () => [`${repo}#${number}`],
    draw,
    key,
    forgetMouse: () => column.forgetMouse(),
    hints: () => keysLine(),
    // What a Debug comment writes of this page: the repository and the Item it is, the right pane
    // on screen when it is not the Overview it opens on, the left column's focus, and the panes the
    // last draw put there.
    encode: () => {
      const tab = state.right === "diff" ? "diff" : null;
      const focus = labels.isOpen() ? "labels" : links.isOpen() ? "links" : column.focus === "history" ? "history" : column.focus === "files" ? "files" : null;
      return {
        stack: {
          s: "item",
          r: repo,
          n: number,
          ...(tab === null ? {} : { tab }),
          ...(focus === null ? {} : { f: focus }),
        },
        panes: log.panes(),
      };
    },
    // While a list or `U`'s question holds the page the footer is that line alone, and an Item that
    // is not there says its own; otherwise the page's keys are `hints()` and the app adds the keys
    // every screen answers.
    footer: (columns) =>
      jump.footer(columns) ??
      heldNoticeWords(state.notice) ??
      (state.confirming ? CONFIRM_LINE : composing() ? COMPOSER_LINE : (labels.footer() ?? links.footer() ?? (state.missing ? MISSING_KEYS : null))),
    helpTitle: () => `Keys on the ${TAB_LABEL[activeTab()]}`,
    help: () => {
      const issue = itemNow()?.kind === "issue";
      const columnKeys = column.columnShown();
      const tab = activeTab();
      const sections = state.missing
        ? MISSING_HELP
        : tab === "diff" || tab === "files"
          ? diffHelp(issue, columnKeys)
          : tab === "history"
            ? historyHelp(issue, columnKeys)
            : overviewHelp(issue, columnKeys);
      return [...sections, ...links.help(), ...labels.help()];
    },
    // Only a screen with an edge to drag takes the mouse: the left column whenever it shows a pane or
    // a fold (never the rail, and not under the composer).
    wantsMouse: () => {
      if (!column.columnShown() || jump.isOpen()) return false;
      if (state.right === "diff" && diffView !== null && diffView.composer !== null) return false;
      return true;
    },
  };
}


/** What the page's own actions act on: the Item the page draws, the footer's last words and the two
 * flags `U` guards and sets, the Links and Labels lists `L` and `t` open and the rows the Links list
 * lists, and what `o`, `y`, `p` and `R` do. */
export interface PageActions {
  /** The Item as its detail draws it: every action but `R` and `t` needs one. */
  detail: ItemDetail | null;
  /** The Item the page has, before or with its detail: `t` needs only it. */
  item: Item | null;
  /** The held footer line and the two flags `U` reads and sets. */
  state: { notice: Notice | null; updating: boolean; confirming: boolean };
  /** Reads the time a timed notice is stamped with, for the app's popup to retire it. */
  clock: Clock;
  /** Hands a timed notice to the app. */
  emitNotice: (notice: Notice) => void;
  /** The Links list `L` opens over the page. */
  links: LinksOverlay;
  /** The Labels list `t` opens over the page. */
  labels: FloatingWindow<LabelsBox>;
  /** The Item's pin, as the store keeps it. */
  pins: Pick<Store, "isPinned" | "pin" | "unpin">;
  /** GitHub's page for the Item, on `o`; the page's redraw after `p` wrote the pin; and its `R`. */
  open: (url: string) => void;
  redraw: () => void;
  refresh: () => void;
}

/**
 * The page's own actions, which every tab answers: `L` and `t` open the Links and Labels lists, `U`
 * asks before it writes the branch behind the PR's base, `o` opens the Item on GitHub, `y` copies
 * it, `p` pins the Issue and `R` reloads the page. False when the key is none of them.
 */
export function keyPage(input: Key, frame: Frame, page: PageActions): boolean | Intent {
  const plain = !input.ctrl && !input.alt;
  const alone = input.alone;
  const { detail } = page;
  if (plain && input.text === "L" && alone && detail) return page.links.open(detail.item);
  if (plain && input.text === "t" && alone && page.item) return page.labels.open(page.item);
  if (plain && input.text === "U" && alone && detail) {
    // Nothing for the branch to catch up on, or no branch at all: the popup says why it wrote
    // nothing, so the key answers on every Item rather than only on the ones it can write.
    if (!behindBase(detail.item, detail.merge)) {
      page.emitNotice(errorNotice(page.clock, noBranchWrite(detail.item, detail.merge)));
      return true;
    }
    // A second `U` while the write runs would write the same branch twice: the footer says so, and
    // goes on saying it until the write it waits for answers.
    if (page.state.updating) {
      page.state.notice = heldNotice(UPDATING_LINE);
      return true;
    }
    page.state.confirming = true;
    return true;
  }
  if (plain && input.text === "o" && alone && detail) {
    page.open(detail.item.url);
    return true;
  }
  if (plain && input.text === "y" && alone && detail) {
    frame.copy(detail.item.url);
    // The app raises the popup and retires it on its redraw tick: the page keeps no state for it.
    return { kind: "copied", url: detail.item.url };
  }
  if (plain && input.text === "p" && alone && detail && detail.item.kind === "issue") {
    const { item } = detail;
    const done = page.pins.isPinned(item.repo, item.number)
      ? page.pins.unpin(item.repo, item.number)
      : page.pins.pin(item.repo, item.number) === "pinned";
    if (!done) return false;
    page.redraw();
    return true;
  }
  if (plain && input.text === "R" && alone) {
    page.refresh();
    return true;
  }
  return false;
}

/** A tab's label: the number that opens it, its name, and what is waiting in it — the History's entries,
 * or the Notes still open on the Diff. A page with no detail yet draws the tab's name alone. */
function tabLabel(tab: PaneTab, detail: ItemDetail | null, open: number): string {
  if (detail === null) return TAB_LABEL[tab];
  if (tab === "history") {
    const n = historyCount(detail);
    return n ? `${TAB_LABEL[tab]} · ${n}` : TAB_LABEL[tab];
  }
  if (tab === "diff") return open ? `${TAB_LABEL[tab]} · ${open}` : TAB_LABEL[tab];
  return TAB_LABEL[tab];
}
