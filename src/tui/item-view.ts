// The Item page in the terminal: a header with the state, the flags and the Links, the tabs over
// one body, and the Links list drawn over them. This module draws what a terminal can hold, and owns what the keys do to what is
// drawn. The chrome, the paging, the Markdown layout and the Link rows are every screen's, and live
// in the modules that own them; the History tab's body is history-tab.ts's, and the Links list's is
// links-tab.ts's.

import { text, truncate, widthOf, wrap, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import {
  behindBase,
  defaultTransport,
  GHOST_AUTHOR,
  type BranchUpdateResult,
  type ChangedFile,
  type Commit,
  type CommitFiles,
  type GhTransport,
  type Item,
  type ItemDetail,
  linkRows,
  type LinkRow,
  type ListedPR,
  type MergeState,
} from "../github/index.ts";
import { commitFiles } from "../commit-files.ts";
import { ago } from "../home.ts";
import { itemMark, type Tone } from "../marks.ts";
import { BASE_ANCHOR, createNote, deleteNote, deleteReply, editNote, editReply, commentsOn, commentsOnCommit, notesOn, openNote, reopenNote, reply, resolveNote, type DiffComment } from "../notes.ts";
import { pullRequestSubject } from "../repo-id.ts";
import type { Poller } from "../poller/index.ts";
import type { Store } from "../store/index.ts";
import { cutLeft } from "./cells.ts";
import { cornerText, coverPanes, drawClosedTab, drawPane, drawPaneMarks, heldNotice, noticeOf, noticeWords, splitPanes, titleLine, type Notice, type TabTitle } from "./chrome.ts";
import { COMPOSER_LINE, composerBox, drawComposer } from "./composer.ts";
import { gChord } from "./chord.ts";
import {
  DIFF_HINTS,
  DIFF_SECTIONS,
  DIFF_TREE_SETTING,
  DIFF_TREE_WIDTH_SETTING,
  DIFF_VIEW_SETTING,
  DIFF_WRAP_SETTING,
  createDiffView,
  diffKey,
  diffTop,
  drawDiff,
  placeBoxes,
  revealLine,
  treeColumnsFor,
  type DiffRemembered,
  type DiffView,
  type NoteActions,
} from "./diff-view.ts";
import { boxesOf } from "./diff-notes.ts";
import { dividerKey, dividerMouse, type Divider, type DividerRoom } from "./divider.ts";
import { ALL_CHANGES, scopeKey, scopeWords, type DiffScope } from "./diff-scope.ts";
import { paneLog, type PaneRow, type PaneSink } from "./encode.ts";
import {
  createHistoryTab,
  cursorEntry,
  drawHistory,
  historyCount,
  historyFooter,
  historyToTop,
  keyHistory,
  refreshHistory,
  type HistoryTab,
} from "./history-tab.ts";
import { NF, drawn, flagWords } from "./icons.ts";
import { answerLink, createLinksTab, drawLinks, keyLinks, linkKey, LINKS_HELP, linksBox, linksFooter, openLinks, type LinksCache, type LinksTab } from "./links-tab.ts";
import { markdownLines, rowText, type Lay } from "./markdown.ts";
import { pageOf } from "./page.ts";
import { palette, type Palette } from "./palette.ts";
import type { HelpEntry, HelpSection, Intent, PaneIntent, Screen, ScreenDeps } from "./screen.ts";
import { EVERYWHERE } from "./screen.ts";
import { keepWrap, keyWrap, wrapOf } from "./wrap.ts";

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

/** The keys the page keeps on every tab: the tabs themselves, the Links list and the branch write.
 * The Diff and the History list these under the rest. */
const TAB_KEYS: readonly HelpEntry[] = [
  ["1 2 3", "Overview / History / Diff"],
  ["go gh gd", "the same tabs"],
  ["L", "the Links list"],
  ["U", "update the branch when it is behind its base"],
];

/** `tab` on the page's own tabs: with the two panes drawn it goes between them, and the page offers
 * it only there. The Diff lists the `tab` its tree answers instead. */
const TAB_PANES: HelpEntry = ["tab", "switch between the Overview and the History"];

/** The keys every tab answers, in the app's words and the tab's: what `j`/`k` and `gg`/`G` move
 * here, and how the owner gets back out — `h` acts inside the History and the Diff. */
const everywhere = (scroll: string, ends: string, back = "q h esc"): readonly HelpEntry[] => [
  ["j k, ↑ ↓", scroll],
  ["d u, ctrl-d ctrl-u", "half a page"],
  ["gg / G", ends],
  ["/", "open Search"],
  ["R", "reload this Item from GitHub"],
  ["?", "this help (? or esc closes it)"],
  [back, "back"],
  ["ctrl-c", "quit"],
];

/** The page's own keys on a tab of its own: the tabs themselves, `tab` where the two panes are drawn
 * — everywhere else it does nothing, so the page does not offer it — and that tab's other keys. */
const pageKeys = (panes: boolean, rest: readonly HelpEntry[]): readonly HelpEntry[] => [
  ...TAB_KEYS,
  ...(panes ? [TAB_PANES] : []),
  ...rest,
];

/** The keys, and what each does on the Overview: the ones every tab answers, then the tabs, the split
 * and the keys the body's own links answer. */
const overviewHelp = (panes: boolean): readonly HelpSection[] => [
  { name: EVERYWHERE, entries: everywhere("scroll the body", "first line / last line") },
  {
    name: "Item page",
    entries: pageKeys(panes, [
      ["< > =", "narrow, widen or reset the split"],
      ["w", "wrap the code's long lines, or cut them at the pane's edge"],
      ["← →", "step the code sideways, with wrapping off"],
      ["p", "pin or unpin the Issue"],
      ["o", "open on GitHub"],
      ["y", "copy the link"],
    ]),
  },
];

/** The Diff's overlay: the keys every tab answers, the page's own, then every key the Diff answers. */
const DIFF_TAB_HELP: readonly HelpSection[] = [
  { name: EVERYWHERE, entries: everywhere("move in the tree, scroll the diff", "first / last row or line", "q esc") },
  { name: "Item page", entries: TAB_KEYS },
  ...DIFF_SECTIONS,
];

/** The History's overlay: the keys every tab answers, the page's own, then every key the list does. */
const historyHelp = (panes: boolean): readonly HelpSection[] => [
  { name: EVERYWHERE, entries: everywhere("move between entries", "first / last entry", "q esc") },
  {
    name: "Item page",
    entries: pageKeys(panes, [
      ["< > =", "narrow, widen or reset the split"],
      ["p", "pin or unpin the Issue"],
    ]),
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

/** The Diff's keys, as `diffKey` owns them on its tab: one that changes nothing there — `h` while
 * wrapping, `tab` with the tree hidden — still stays out of the app's hands, so `h` never goes back
 * and `tab` never cycles the Item's tabs. */
const DIFF_KEYS: ReadonlySet<string> = new Set([
  "j",
  "k",
  "d",
  "u",
  "G",
  "g",
  "h",
  "l",
  "0",
  " ",
  "]",
  "[",
  "}",
  "{",
  "n",
  "N",
  "t",
  "s",
  "w",
  "<",
  ">",
  "=",
  "o",
  "y",
  "V",
  "c",
  "r",
  "e",
  "x",
  "a",
]);

const diffOwns = (key: Key): boolean => {
  if (key.name === "tab" || key.name === "enter" || key.name === "down" || key.name === "up") return true;
  if (key.alt) return false;
  if (key.ctrl) return key.text === "d" || key.text === "u";
  return DIFF_KEYS.has(key.text);
};

type Tab = "overview" | "history" | "diff";

/** The tabs in their order: a PR has all three, an Issue no Diff. */
const TABS: readonly Tab[] = ["overview", "history", "diff"];
const TAB_LABEL: Record<Tab, string> = { overview: "Overview", history: "History", diff: "Diff" };

/** The name a tab's pane goes by in a Debug comment's file: the Overview is `over`, the History `hist`,
 * and a tab folded to its title line is the same pane with no body. */
const PANE_NAME: Record<Tab, string> = { overview: "over", history: "hist", diff: "diff" };

/** The terminal columns from which the Item page sets the panes side by side, and the Overview's
 * own width there: the History takes what the divider leaves. */
const WIDE_COLUMNS = 150;
const OVERVIEW_COLUMNS = 80;

/** Where the owner's split of the two panes is kept: the Overview's columns, as a number.
 * `<` and `>` move it by a `DIVIDER_STEP`, `=` puts it back to `SPLIT_DEFAULT`, and it never goes
 * below `SPLIT_MIN` or closer to the page's edge than the History's own `SPLIT_GAP`. */
export const SPLIT_SETTING = "tui.item.split";
export const SPLIT_DEFAULT = OVERVIEW_COLUMNS;
const SPLIT_MIN = 60;
const SPLIT_GAP = 40;

/** The split the store remembers, and the one the page draws in `columns`: the Overview's width is
 * the split, and the History keeps at least `SPLIT_GAP` columns less the divider's one. Something
 * that is not a count of columns at all is the default. */
const rememberedSplit = (value: string | null): number =>
  value !== null && /^\d+$/.test(value.trim()) ? Number(value) : SPLIT_DEFAULT;
const splitWithin = (columns: number, page: number): number => Math.max(SPLIT_MIN, Math.min(page - SPLIT_GAP, columns));

/** Whether the page draws the Overview and the History side by side: at `WIDE_COLUMNS` or more.
 * Below that it draws one pane as it always has. */
const isWide = (columns: number): boolean => columns >= WIDE_COLUMNS;

/** The columns the History opens beside the open Diff: about the columns the Diff's file tree takes,
 * found as the width where the tree's own rule gives the Diff left beside it the same width. */
const historyBesideColumns = (columns: number, tree: (diffColumns: number) => number): number => {
  let best = 0;
  let closest = Infinity;
  for (let width = 0; width < columns; width += 1) {
    const gap = Math.abs(tree(columns - 1 - width) - width);
    if (gap >= closest) continue;
    closest = gap;
    best = width;
    if (gap === 0) break;
  }
  return best;
};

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
    tab: "overview" as Tab,
    /** Whether the Diff stays open beside the History on the wide page. */
    diffOpen: false,
    /** Which changes the Diff shows: the whole pull request, or one commit. */
    scope: ALL_CHANGES as DiffScope,
    /** Why the commit the Diff asked for did not arrive, by the sha it was asked for: the body says so
     * until another scope or another `enter` asks again. */
    commitError: null as { sha: string; message: string } | null,
    /** The Overview body's first line on screen, and how far it can go. */
    top: 0,
    max: 0,
    /** How many rows of the body `d` or `u` move through: half of what shows, at least one. */
    page: 5,
    /** Whether `U`'s question waits for its answer. */
    confirming: false,
    /** What the last write said: the footer says it until its time is up or the next key. */
    notice: null as Notice | null,
    /** Whether a reload is in flight: the corner says so until it lands. */
    reloading: false,
    /** Whether `U`'s branch write is in flight: a second one would write the same branch twice. */
    updating: false,
    /** What the page knows about an Item that will not arrive: the word it draws, or null while one may. */
    missing: null as string | null,
    /** A `g` that a second key makes `gg` or a tab chord. */
    chord: gChord(),
    /** The Overview's columns on the wide page, as the owner last set them: what the store
     * remembered, and what `<`, `>` and the mouse move. */
    split: rememberedSplit(deps.store.setting(SPLIT_SETTING)),
    /** Whether the Overview wraps its preformatted lines: the store's, until `w` turns it the other
     * way. With it off each code line is one row, cut at the pane's edge. */
    wrap: wrapOf(deps.store),
    /** How far the Overview's code is stepped sideways with wrapping off: the columns before it, and
     * how far it can go, as the last draw found it. A wrapped body has nothing off to the side. */
    left: 0,
    leftmost: 0,
    /** Whether the mouse holds the split: a press on the divider starts it, a drag moves it, and the
     * button's let-go ends it. */
    dragging: false,
    /** The body's columns as the last frame drew it: what says the page has its two panes. */
    columns: 0,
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
  /** The commit reads in flight, by sha: a second `enter` on the same commit waits for the first
   * instead of asking GitHub for it twice. */
  const pendingCommits = new Map<string, Promise<void>>();

  const detailNow = (): ItemDetail | null => deps.store.getItem(repo, number)?.value ?? null;
  /** The Item the page draws: the detail's once it lands, else the one the repository's listing
   * carries, which holds the header and the Overview's body. Null when the listing has it not. */
  const itemNow = (): Item | null => detailNow()?.item ?? deps.store.itemSummary(repo, number);
  const hasDiff = (): boolean => itemNow()?.kind === "pr";
  /** Whether the Allowlist holds this repository: one outside it is never fetched. */
  const isTracked = (): boolean => deps.store.trackedRepositories().includes(repo);

  /** What the Diff's view was built from: the scope, the files it shows and the commit the links
   * point at. A refresh that says the same thing reuses the view, scroll and all. */
  const stampOf = (detail: ItemDetail, files: readonly ChangedFile[]): string => {
    const commit = state.scope.kind === "commit" ? state.scope.commit.oid : (detail.commits.at(-1)?.oid ?? "");
    const parent = state.scope.kind === "commit" ? (commitReadOf(state.scope.commit.oid)?.parent ?? "") : "";
    const listed = files.map((file) => `${file.path}\u0000${file.additions}\u0000${file.deletions}\u0000${file.patch ?? ""}`);
    return `${scopeKey(state.scope)}\u0000${commit}\u0000${parent}\u0000${listed.join("\u0001")}`;
  };

  /** A cached commit read, or one cached before the parent was carried, whose files still answer. */
  const commitReadOf = (sha: string): CommitFiles | null => {
    const cached = deps.store.getCommitFiles(repo, sha);
    if (cached === null) return null;
    const value: unknown = cached.value;
    return Array.isArray(value) ? { files: value as ChangedFile[], parent: null } : (value as CommitFiles);
  };

  /** The files the scope's Diff shows: the pull request's own, or the commit's as the cache holds
   * them. Null while a commit's files have not arrived, or when they could not. */
  const scopeFilesOf = (detail: ItemDetail): readonly ChangedFile[] | null =>
    state.scope.kind === "all" ? detail.files : (commitReadOf(state.scope.commit.oid)?.files ?? null);

  /**
   * What the Diff writes Notes through: the owner at the keyboard writes every row the owner may
   * write, `fv` writes the agent's through the same store, and `src/notes.ts` owns who may write what.
   */
  const diffNotes: NoteActions = {
    tracked: () => isTracked(),
    write: (draft, body) => createNote(deps.store, { subject: pullRequestSubject(repo, number), ...draft, author: "owner", body }),
    reply: (note, body) => reply(deps.store, note, body, "owner"),
    editNote: (note, body) => editNote(deps.store, note, body),
    editReply: (id, body) => editReply(deps.store, id, body),
    deleteNote: (note) => deleteNote(deps.store, note),
    deleteReply: (id) => deleteReply(deps.store, id),
    resolve: (note) => resolveNote(deps.store, note),
    reopen: (note) => reopenNote(deps.store, note),
  };

  /**
   * The Diff's view of a PR's files: the store's remembered choices the first time, and the view's
   * own after that, so a refresh that rebuilds it keeps the choices the owner made.
   */
  function diffFor(detail: ItemDetail, files: readonly ChangedFile[]): DiffView {
    const commitSha = state.scope.kind === "commit" ? state.scope.commit.oid : null;
    const parent = commitSha === null ? null : (commitReadOf(commitSha)?.parent ?? null);
    const oldAnchor = commitSha === null ? BASE_ANCHOR : parent;
    // The boxes are the store's Notes and the GitHub Comments the detail carries. The Notes are stamped
    // with the store's own revision, so a Note or a reply another caller wrote — this front end's or the
    // other's — is seen without placing them against the patch on every draw; the Comments come with the
    // detail object, which stands still until a refresh replaces it.
    const notes = deps.store.revision();
    // Every box this detail has, read once: the view keeps them until the store or the detail moves.
    const comments = (): DiffComment[] =>
      commitSha === null
        ? commentsOn(deps.store, repo, number, detail, true)
        : commentsOnCommit(deps.store, repo, number, files, parent);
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
    const remembered: DiffRemembered =
      diffView === null
        ? {
            view: deps.store.setting(DIFF_VIEW_SETTING),
            tree: deps.store.setting(DIFF_TREE_SETTING),
            wrap: deps.store.setting(DIFF_WRAP_SETTING),
            width: deps.store.setting(DIFF_TREE_WIDTH_SETTING),
          }
        : {
            view: diffView.split === null ? null : diffView.split ? "split" : "stacked",
            tree: diffView.treeShown ? "shown" : "hidden",
            wrap: diffView.wrap ? "on" : "off",
            width: diffView.treeWidth === null ? null : String(diffView.treeWidth),
          };
    diffView = createDiffView(state.scope, files, {
      remembered,
      remember: (key, value) => deps.store.putSetting(key, value),
      repo: detail.item.repo,
      // A commit's Diff links its lines at that commit; the pull request's links at its head.
      commit: state.scope.kind === "commit" ? state.scope.commit.oid : (detail.commits.at(-1)?.oid ?? null),
      comments: comments(),
      // A Note is anchored to the commit its right side shows — the PR's head, or the commit a
      // commit's Diff shows; the last commit the detail knows is the head of a detail GitHub sent
      // none for. Its old side anchors to the base, or to the commit's parent.
      head: commitSha ?? detail.headRefOid ?? detail.commits.at(-1)?.oid ?? null,
      oldAnchor,
      notes: diffNotes,
    });
    diffStamp = stamp;
    boxesRevision = notes;
    diffFrom = detail;
    return diffView;
  }

  /** The Diff's own state that only `diffKey` tends dies with every key the page answers itself,
   * because those keys never reach it: a held `z` is half a fold (`z 1 3 space` folds, it does not
   * finish a `z space`), and `d`'s question has been left behind with the box it was about. */
  const forgetDiff = (): void => {
    if (diffView === null) return;
    diffView.halfZ = false;
    diffView.deleting = null;
  };

  /** Every Link this Item has, as its page lists and counts them: one row per Item the Links name. */
  const rowsOf = (item: Item): LinkRow[] => linkRows(item, deps.store.incomingLinks(item.repo, item.number));

  /** Whether the page draws the Diff and the History side by side at `columns` body columns. */
  const diffBeside = (columns: number): boolean => isWide(columns) && hasDiff() && state.diffOpen;

  /** Whether the page draws the Overview and the History side by side at `columns` body columns. */
  const panes = (columns: number): boolean => isWide(columns) && !diffBeside(columns);

  /** The columns the split is measured and clamped in: the frame's own, less the margin on each
   * side. */
  const splitPage = (frame: Frame): number => Math.max(0, frame.rect.columns - 2);

  /** The Overview's columns as this frame draws them: the split clamped to what the page's own
   * columns allow. The keys and the drag go by these, so the first key on a split the page had to
   * clamp still moves the divider the whole step. */
  const drawnSplit = (frame: Frame): number => splitWithin(state.split, splitPage(frame));

  /** The page's own rect: the body's, one column of margin in from each side, and the frame's rows.
   * The draw takes its columns and where they start from here, and the keys measure the split in
   * this same rect, so the divider a press takes hold of is the column the frame draws. */
  const pageRect = (frame: Frame): Rect => ({ x: frame.rect.x + 1, y: frame.rect.y, columns: splitPage(frame), rows: frame.rect.rows });

  /** The blank column the split leaves between the page's two panes: the edge the divider stands in,
   * asked of the same page rect the draw splits. */
  const splitEdge = (frame: Frame): number => splitPanes(pageRect(frame), [drawnSplit(frame), -100]).edge;

  /** What the divider is told of this frame: the Overview's columns as drawn, and what the page's
   * own columns let them be — never under `SPLIT_MIN`, never nearer the edge than `SPLIT_GAP`. */
  const splitRoom = (frame: Frame): DividerRoom => ({
    drawn: drawnSplit(frame),
    clamp: (width) => splitWithin(width, splitPage(frame)),
  });

  /** The split as the divider holds it: the Overview's columns, and whether the mouse has them. */
  const splitNow = (): Divider => ({ width: state.split, dragging: state.dragging });

  /** Takes the divider's answer as the page's split. The Overview has no share of its own to fall
   * back on, so a width of null is `SPLIT_DEFAULT`. */
  const takeSplit = (next: Divider): void => {
    state.split = next.width ?? SPLIT_DEFAULT;
    state.dragging = next.dragging;
  };

  /** What the store keeps of the split: the Overview's columns, for the next Item and the next
   * start. */
  const rememberSplit = (width: number | null): void => deps.store.putSetting(SPLIT_SETTING, String(width ?? SPLIT_DEFAULT));

  /** What the store keeps of the wrap: on or off, for the next Item and the next start. */
  const rememberWrap = (wrap: boolean): void => keepWrap(deps.store, wrap);

  /**
   * The mouse on the wide page: the left button on the divider's column takes the split, a drag
   * moves it, and letting go ends the drag and remembers where it went. The wheel and a click
   * anywhere else are nothing new, so the page says it answered nothing.
   */
  function mouseKey(input: Key, frame: Frame): boolean {
    if (!panes(frame.rect.columns)) return false;
    const room = splitRoom(frame);
    const answer = dividerMouse(splitNow(), input, { ...room, edge: splitEdge(frame) }, rememberSplit);
    if (answer === null) return false;
    takeSplit(answer.state);
    return answer.answered;
  }

  /** Whether the composer over the Diff holds the page: it takes every key while it is open, so the
   * footer and `?` say its keys and nothing else's. */
  const composing = (): boolean => state.tab === "diff" && diffView !== null && diffView.composer !== null;

  /** What the footer says this page's keys do: only the tabs the Item has, the split's keys only
   * while this frame draws both panes, `U` only where it writes a branch behind its base, and how
   * many Links the page lists. On the Diff tab the Diff's own keys stand in for them, since it
   * answers more of the page's than the page does there. */
  const keysLine = (): string => {
    const detail = detailNow();
    const item = itemNow();
    if (state.tab === "diff" && item?.kind === "pr") return DIFF_HINTS;
    if (state.tab === "history") return historyFooter();
    const tabs = item?.kind === "pr" ? "1/2/3" : "1/2";
    const parts = [`${tabs} tabs`, "j k scroll"];
    if (panes(state.columns)) parts.push("< > = split");
    parts.push("w wrap");
    parts.push(`L Links (${item ? rowsOf(item).length : 0})`);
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
    state.notice = noticeOf(deps.clock, result.status === "updated" ? "Branch updated" : result.message);
    deps.redraw();
  }

  /** Caches the Overview's Markdown laid out for this width, once per frame's styles. */
  const lay = markdownLines();

  /** What the last draw put on screen, as a Debug comment's file writes it: the header, the tabs' panes
   * and the Links list over them, recorded as they were drawn. */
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

  /** The Links list: whether it is over the page, the Link its keys are on, and its first drawn line. */
  const linksTab = createLinksTab();

  /** What the Links box reads of the cache: the Item each Link names, and its repository's PRs. */
  const linksCache: LinksCache = {
    item: (at, n) => deps.store.itemSummary(at, n),
    openPRs: (at) => deps.store.getRepo(at)?.value.openPRs ?? [],
  };

  /**
   * The History tab's entries for this detail: the adapter that carries the cursor onto the entry it
   * was on, and the folds and the scroll with it. A page with no detail yet leaves the tab as it
   * stands, and lists nothing.
   */
  const historyFor = (detail: ItemDetail | null): HistoryTab => {
    historyTab.activeKey = scopeKey(state.scope);
    return detail === null ? historyTab : refreshHistory(historyTab, detail, detail.item.kind === "pr");
  };

  /** Asks for the commit's changed files through `commitFiles`, which reads the cache for a sha it
   * already holds and only fetches a new one; the first request for a sha wins and a second `enter`
   * waits for it. The cache answers the next draw; a failure is the body's to say. */
  const loadCommit = (commit: Commit): void => {
    const sha = commit.oid;
    if (pendingCommits.has(sha)) return;
    const leaving = (): void => {
      pendingCommits.delete(sha);
      if (state.scope.kind === "commit" && state.scope.commit.oid === sha) deps.redraw();
    };
    const work = commitFiles(deps.store, repo, sha, deps.githubTransport ?? defaultTransport, deps.clock)
      .then((files) => {
        if (files !== null) return;
        if (state.scope.kind === "commit" && state.scope.commit.oid === sha) {
          const message = `${repo} is ${NOT_TRACKED}`;
          state.commitError = { sha, message };
          state.notice = noticeOf(deps.clock, `could not load commit: ${message}`);
        }
      })
      .catch((error: unknown) => {
        if (state.scope.kind === "commit" && state.scope.commit.oid === sha) {
          const message = error instanceof Error ? error.message : String(error);
          state.commitError = { sha, message };
          state.notice = noticeOf(deps.clock, `could not load commit: ${message}`);
        }
      })
      .finally(leaving);
    pendingCommits.set(sha, work);
  };

  /** Picks what the Diff shows and, from the History, opens it: All changes or the commit's own files.
   * A commit already cached draws at once; one not yet read says the page is loading while `loadCommit`
   * asks. `enter` on the same commit again asks through `commitFiles` only when it fetched nothing
   * (an error), and otherwise finds the cache. */
  const chooseScope = (next: DiffScope, open: boolean): true => {
    const sameScope = scopeKey(state.scope) === scopeKey(next);
    const openDiff = (): void => {
      // Beside the History on a wide page that already draws the Diff, the keys stay on the History
      // so the owner can pick the next commit without leaving the list.
      if (state.tab === "history" && diffBeside(state.columns)) return;
      state.tab = "diff";
      state.diffOpen = true;
    };
    state.scope = next;
    historyTab.activeKey = scopeKey(next);
    if (next.kind === "commit") {
      if (!sameScope || state.commitError?.sha === next.commit.oid) state.commitError = null;
      if (open) openDiff();
      loadCommit(next.commit);
      return true;
    }
    // All changes has no read to wait for: the detail already carries its files, and its view comes
    // back from the cache on the next draw.
    state.commitError = null;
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
    const mark = drawn(itemMark(item));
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
    // from one draws them before the detail lands; what only the detail says, it says later.
    const listed = detail === null ? inListing(item.repo, item.number) : null;
    const parts: Part[] = [];
    if (item.kind === "pr") {
      // The flags' words are every screen's: the review, the checks and Copilot's Verdict, with the
      // checks counted when the detail's runs are here to count.
      const words = flagWords(
        {
          isDraft: item.isDraft,
          reviewDecision: detail?.reviewDecision ?? listed?.reviewDecision ?? null,
          checks: listed?.checks ?? null,
          copilot: detail?.copilot ?? listed?.copilot ?? null,
        },
        detail?.checks ?? null,
      );
      for (const word of words) parts.push({ ...word, ink: word.tone });
    }
    const note = noteOf(item, detail?.merge ?? null);
    if (note) parts.push(note);
    if (item.kind === "issue") {
      // An Issue says which Issue holds it and whether the owner pinned it, before its Links.
      const parent = item.links.find((at) => at.kind === "parent");
      if (parent) parts.push({ glyph: null, ink: null, word: `sub-issue of #${parent.number}`, tone: "muted" });
      if (deps.store.isPinned(item.repo, item.number)) parts.push({ glyph: null, ink: null, word: "pinned on Home", tone: "muted" });
    }
    if (links) parts.push({ glyph: null, ink: null, word: `${links} ${links === 1 ? "Link" : "Links"}`, tone: "muted" });
    if (!parts.length) return done(y);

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
    return done(y + 1);
  }

  /** Draws the Overview's body into `pane`, laid out in `columns`: the body from `state.top`, and the
   * page's own empty state. The pane is a box, so its own borders say what lies past it — the caller
   * draws them with `drawPaneMarks`. It owns the Overview's scroll — the clamp, the page and the
   * maximum — so the wide page and the single pane both keep it one way. A body laid with wrapping off
   * cuts each preformatted row at the pane's edge and steps it `state.left` columns to the left: the
   * prose around it always wraps, and never moves. */
  function drawOverview(frame: Frame, pane: Rect, item: Item, columns: number, log: PaneSink): void {
    const muted = frame.styles.style(frame.theme.muted);
    const laid = lay(frame, item.body.trim(), columns, state.wrap);
    const rows = laid.lines;
    state.leftmost = Math.max(0, laid.wide - columns);
    if (state.left > state.leftmost) state.left = state.leftmost;
    state.page = pageOf(pane.rows);
    state.max = Math.max(0, rows.length - pane.rows);
    if (state.top > state.max) state.top = state.max;
    const shown = rows.slice(state.top, state.top + pane.rows);
    for (const [offset, row] of shown.entries()) {
      const line = laid.code[state.top + offset] ? cutLeft(row, state.left) : row;
      let x = pane.x;
      for (const span of line) x = text(frame, x, pane.y + offset, span.text, span.style, pane);
      // The row as data, and the whole line it was cut from when the pane's edge, or the columns a body
      // stepped sideways, left some of it off screen.
      const words = rowText(row);
      const shownWords = truncate(rowText(line), pane.columns);
      log.line(shownWords, shownWords === words ? undefined : words);
    }
    if (!item.body.trim() && pane.rows > 0) {
      text(frame, pane.x, pane.y, "empty", muted, pane);
      log.line("empty");
    }
    log.at({ sc: state.top, wrap: state.wrap });
  }

  /** The PR a Link names, as its repository's cached listing carries it: the fields its three flag
   * slots read. A Link to an Issue, or to a PR only its own page holds, has none. */
  const inListing = (at: string, n: number): ListedPR | null =>
    deps.store.getRepo(at)?.value.openPRs.find((pr) => pr.number === n) ?? null;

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
    // The mouse and the split's keys go by what this frame draws: the page's own columns.
    state.columns = body.columns;
    const wide = isWide(body.columns);
    // The Diff is a pane beside the History on the wide page; below that it takes the page.
    if (!wide) state.diffOpen = state.tab === "diff";
    else if (state.tab === "diff") state.diffOpen = true;
    const beside = diffBeside(body.columns);
    // Mouse reporting follows the panes, so a drag the page left mid-air — `3`, or a page narrowed
    // below `WIDE_COLUMNS` — never gets the release it waits for: the drag ends with the panes, and
    // a later drag with no press since moves nothing.
    if (!panes(state.columns)) state.dragging = false;
    // The Diff's tree holds its own drag, and its edge stops drawing with the tree — `t`, or another
    // tab — so that drag ends where the edge does, the same way.
    if (diffView !== null && !((state.tab === "diff" || beside) && diffView.treeShown && detail !== null)) diffView.dragging = false;
    const rect: Rect = { ...pageRect(frame), y: body.y, rows: body.rows };
    // An Item the page has said is not there has no age to report: the corner ages data, and there is none.
    const corner = state.missing ? null : cornerText(deps.poller.status(), cached?.fetchedAt ?? null, state.reloading, now);
    const item = itemNow();
    if (item === null) {
      // An Item the page knows will not arrive says so, instead of waiting for one that never comes.
      const word = state.missing ?? (isTracked() ? LOADING : NOT_TRACKED);
      if (rect.rows > 0) text(frame, rect.x, rect.y, word, muted, rect);
      return corner;
    }

    const links = rowsOf(item);
    const bottom = body.y + body.rows;
    const y = drawHead(frame, rect, item, detail, links.length, now, rect.y, bottom, log);
    // One blank row under the header, then the accordion of tabs: an open one is a pane, a closed one
    // the line its title makes. Two rows are all the page needs before its body.
    if (y + 1 >= bottom) return corner;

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
    const titleOf = (tab: Tab): TabTitle => ({
      number: String(TABS.indexOf(tab) + 1),
      words: tab === "diff" ? scopeWords(state.scope, tabLabel(tab, detail, openNotes)) : tabLabel(tab, detail, openNotes),
    });
    // A closed tab folds to its title on one muted line, in the rows its pane would have taken: its
    // pane in the file is that one line, titled with what it draws there.
    const folded = (line: Rect, tab: Tab): void => {
      if (line.rows <= 0) return;
      drawClosedTab(frame, line, titleOf(tab));
      log.open(PANE_NAME[tab], line, { t: titleLine(titleOf(tab)) });
    };
    /** Draws a tab's body in the box it is given: the Overview's or the History's own pane, or the
     * Diff's two, which the Diff titles itself. The pane goes into the Debug comment as it is drawn —
     * the page says its box and its title, the tab's own module the rows that land in it. */
    const openTab = (tab: Tab, box: Rect): void => {
      if (tab === "diff") {
        // A page with no detail yet has no Diff to draw: the box it takes says the page is waiting. The
        // Diff draws its own panes otherwise — the file list and the patch, or the Note being written
        // over them — and writes them to the comment itself.
        if (detail === null) {
          log.open("diff", box);
          loading(box);
        } else if (box.rows > 0) {
          const files = scopeFilesOf(detail);
          if (files === null) {
            // A commit's files have not landed, or the read said why they could not: the Diff's own
            // pane says so, under the title it would draw them with.
            const sha = state.scope.kind === "commit" ? state.scope.commit.oid : null;
            const failed = sha !== null && state.commitError?.sha === sha ? state.commitError.message : null;
            const word = failed !== null ? `could not load commit: ${failed}` : !isTracked() ? `could not load commit: ${repo} is ${NOT_TRACKED}` : LOADING;
            const title = titleOf("diff");
            const border = titleLine(title);
            const roomy = box.columns >= 3 && box.rows >= 3;
            log.open("diff", box, roomy ? { bd: "s", t: border } : {});
            const inner = roomy ? drawPane(frame, box, { title: border, hint: title.number, focused: state.tab === "diff" }) : box;
            if (inner.rows > 0 && inner.columns > 0) {
              text(frame, inner.x, inner.y, truncate(word, inner.columns), muted, inner);
              log.line(word);
            }
            return;
          }
          const view = diffFor(detail, files);
          // The composer stands over the whole pane and takes every key: the panes under it give up the
          // border that says the keys are theirs. A pane too small for the box closes it here, before
          // the footer offers keys that could not be typed in.
          const writing = view.composer === null ? null : composerBox(box);
          if (view.composer !== null && writing === null) view.composer = null;
          if (writing) coverPanes(frame);
          drawDiff(frame, box, view, theme, now, titleOf("diff"), log, state.tab === "diff");
          if (writing !== null && view.composer !== null) drawComposer(frame, writing, view.composer, "", log);
        }
        return;
      }
      // The tab's own pane, its title on the box's top border: the pane the keys are in says so with a
      // heavy border, and the box says how far it is scrolled in its own borders — the lines above it
      // in the top one, the ones below it in the bottom one. A box narrower or shorter than two cells
      // of its own has no room for a body: there the body takes the rows with no border to eat them.
      const title = titleOf(tab);
      const border = titleLine(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open(PANE_NAME[tab], box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title: border, hint: title.number, focused: state.tab === tab }) : box;
      if (tab === "overview") {
        drawOverview(frame, inner, item, inner.columns, log);
        if (roomy) drawPaneMarks(frame, box, { title: border, above: state.top, below: state.max - state.top });
        return;
      }
      // The History draws in the whole pane: its ages and its bands reach the pane's edge, and its
      // prose keeps the readable measure `drawHistory` caps it to. Only the pane with the keys bands
      // its cursor: the Overview may be open beside it, and only one row may look selected.
      if (detail === null) loading(inner);
      else {
        const marks = drawHistory(historyFor(detail), frame, inner, state.tab === tab, now, panelLay(), log);
        if (roomy) drawPaneMarks(frame, box, { title: border, ...marks });
      }
    };

    // The tabs this Item has, in their order: an Issue's page offers no Diff.
    const tabs: readonly Tab[] = TABS.filter((tab) => tab !== "diff" || item.kind === "pr");

    // The two panes are the page above `WIDE_COLUMNS`: the Overview and the History, or the Diff and
    // the History beside it while the Diff is open. Below that it draws one tab as it always has.
    // The line the Diff folds to at the panes' foot, where the Item has one.
    const foldedDiff = hasDiff() ? 1 : 0;
    const spot: Rect = !wide
      ? { ...content, y: content.y + tabs.indexOf(state.tab), rows: Math.max(0, content.rows - (tabs.length - 1)) }
      : beside
        ? { ...content, y: content.y + 1, rows: Math.max(0, content.rows - 1) }
        : { ...content, rows: Math.max(0, content.rows - foldedDiff) };
    // The Links box is where the keys go while it is open, so the panes it stands over give up the
    // border that marks them — where it draws: a page with no room for one whole Link draws no box,
    // and leaves them the border. Only an open list draws, and only over the page's own Item.
    const listed = linksTab.open && detail !== null;
    // The box stands inside the tab's own box, as the Preview's box stands inside its own: on the row
    // under the title its top border carries, which is the first row it may clear.
    const over: Rect = { ...spot, y: spot.y + 1, rows: Math.max(0, spot.rows - 1) };
    const boxed = listed ? linksBox(over, bottom, links, item, linksCache) : null;
    // No room, no list: a list that has lost its box — the page resized under it — closes here, before
    // the footer says what its keys do, so it never holds the keys or shows its footer while it cannot
    // draw.
    if (linksTab.open && boxed === null) linksTab.open = false;
    if (boxed) coverPanes(frame);
    if (!wide) {
      // The narrow page: the tab on screen open, every other one folded to its line in tab order — the
      // ones before it above it, the ones after it below.
      let line = content.y;
      for (const tab of tabs) {
        if (tab === state.tab) {
          line = spot.y + spot.rows;
          continue;
        }
        if (line < content.y + content.rows) folded({ x: rect.x, y: line, columns: rect.columns, rows: 1 }, tab);
        line += 1;
      }
      openTab(state.tab, spot);
    } else if (beside) {
      // The wide page with the Diff open: the Overview folds to its line above them, the History opens
      // to the right of the Diff at about the columns the Diff's file tree takes, and the blank column
      // between them keeps the split's edge.
      folded({ x: rect.x, y: content.y, columns: rect.columns, rows: Math.min(1, content.rows) }, "overview");
      const setting = deps.store.setting(DIFF_TREE_WIDTH_SETTING);
      const width = historyBesideColumns(spot.columns, (diff) => treeColumnsFor(diff, setting));
      const { first, second } = splitPanes(spot, [Math.max(0, spot.columns - 1 - width), -100]);
      openTab("history", second);
      openTab("diff", first);
    } else {
      // The wide page: the Overview and the History open side by side, the split's blank column the
      // divider maps to in between, and the Diff folded to its line under them — an Issue has none, so
      // there the panes take its row.
      const columns = splitWithin(state.split, rect.columns);
      const { first, second } = splitPanes(spot, [columns, -100]);
      openTab("overview", first);
      openTab("history", second);
      folded({ x: rect.x, y: spot.y + spot.rows, columns: rect.columns, rows: Math.max(0, Math.min(foldedDiff, content.rows)) }, "diff");
    }

    if (boxed) drawLinks(linksTab, frame, boxed, linksCache, log);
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
    return answerLink(answer, frame, deps.open, (repo, number) => itemScreen(deps, repo, number));
  }

  /** The Diff's answer as the page's, with what a write said put on the footer: the Diff forgets it as
   * the page takes it. */
  function diffAnswer(view: DiffView, input: Key, frame: Frame): boolean | Intent {
    const answer = diffKey(view, input);
    if (view.notice !== null) {
      state.notice = noticeOf(deps.clock, view.notice);
      view.notice = null;
    }
    return paneAnswer(answer, frame);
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
    state,
    links: linksTab,
    rows: rowsOf,
    pins: deps.store,
    open: deps.open,
    redraw: deps.redraw,
    clock: deps.clock,
    refresh: () => void refresh(true, true),
  });

  /** Applies the page's own keys: the ones every screen answers are the app's. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const alone = input.alone;
    const detail = detailNow();
    // The footer's last words are the last thing done: any key moves past them, whatever their time.
    state.notice = null;

    // The composer over the Diff holds every key while it is open, the page's `g` chord and its tab
    // numbers included, so nothing typed into a Note's body moves the page under it. It is held here
    // rather than in the Diff's tab below because those keys are the page's — and because the box
    // outlives the Item: a repository untracked under an open box still answers `ctrl+s`, and the
    // refusal it earns closes the box and says why.
    if (composing() && diffView !== null) return diffAnswer(diffView, input, frame);

    // `U`'s question holds every key: `y` writes the branch, and anything else cancels.
    if (state.confirming) {
      state.confirming = false;
      if (detail && plain && alone && input.text === "y") void update(detail.item);
      return true;
    }
    // The list holds the page while it is open: its own keys first, then `o` and `y` on the Link the
    // keys are on, as they answer on Home's list.
    if (linksTab.open && detail) {
      const rows = rowsOf(detail.item);
      const answer = keyLinks(linksTab, input, rows);
      return paneAnswer(answer === false ? linkKey(linksTab, input, rows, linksCache) : answer, frame);
    }
    if (input.name === "mouse") {
      // The Diff takes the mouse whenever it draws its tree, whichever pane holds the keys, because it
      // owns the edge between its panes; everywhere else the page's two panes take it.
      if ((state.tab === "diff" || diffBeside(frame.rect.columns)) && detail?.item.kind === "pr") {
        const files = scopeFilesOf(detail);
        return files === null ? true : paneAnswer(diffKey(diffFor(detail, files), input), frame);
      }
      return mouseKey(input, frame);
    }

    const tab = (to: Tab): true => {
      // The History keeps the Diff open beside it on the wide page when it was already open.
      if (!(to === "history" && diffBeside(state.columns))) state.diffOpen = to === "diff";
      state.tab = to;
      state.chord.forget();
      forgetDiff();
      return true;
    };
    // A held `g` waits for its chord; anything else forgets it. The page keeps the one `g` state:
    // its second press is `gg`, which the page answers for the tab it is on.
    const chord = state.chord.feed(input);
    if (chord === "held") {
      // The page holds this `g`, so the Diff hears nothing of it: `z g space` folds.
      forgetDiff();
      return true;
    }
    if (chord === "gg") {
      if (state.tab === "diff" && detail?.item.kind === "pr") {
        const files = scopeFilesOf(detail);
        return files === null ? true : diffTop(diffFor(detail, files));
      }
      // `gg` on the History tab is the entry list's first entry, as it is the Diff's first line.
      if (state.tab === "history" && detail) {
        historyToTop(historyFor(detail));
        return true;
      }
      state.top = 0;
      return true;
    }
    if (chord === "second") {
      if (plain && input.text === "o") return tab("overview");
      if (plain && input.text === "h") return tab("history");
      if (plain && input.text === "d" && hasDiff()) {
        // A thread's `gd` goes further than the tab: the file unfolded, at the line it hangs on.
        if (state.tab === "history" && detail) revealThread(detail);
        return tab("diff");
      }
    }

    if (plain && input.text === "1") return tab("overview");
    if (plain && input.text === "2") return tab("history");
    if (plain && input.text === "3" && hasDiff()) return tab("diff");

    // With the Diff open beside the History on the wide page, `tab` cycles the panes drawn there: the
    // file tree, the Diff, then the History — and from the History back to the tree.
    if (input.name === "tab" && diffBeside(frame.rect.columns)) {
      if (state.tab === "history") {
        if (diffView !== null) diffView.focus = diffView.treeShown ? "tree" : "diff";
        return tab("diff");
      }
      if (state.tab === "diff") {
        const toHistory = diffView === null || !diffView.treeShown || diffView.focus === "diff";
        if (toHistory && (diffView === null || diffView.deleting === null)) return tab("history");
      }
    }

    // On its tab the Diff answers its own keys, and keeps the ones it does nothing with out of the
    // app's hands. What it does not answer — `L`, `U`, `R` — falls through to the page's below.
    if (state.tab === "diff" && detail?.item.kind === "pr") {
      const deleting = diffView !== null && diffView.deleting !== null;
      // `a` comes back to the whole pull request from a commit's Diff, whichever pane has the keys.
      if (!deleting && plain && alone && input.text === "a") {
        forgetDiff();
        if (diffView !== null) diffView.selection = null;
        return chooseScope(ALL_CHANGES, false);
      }
      const files = scopeFilesOf(detail);
      if (files !== null) {
        const answer = diffAnswer(diffFor(detail, files), input, frame);
        if (answer !== false) return answer;
      }
      if (diffOwns(input)) return true;
    }

    // On its tab the History list answers its own keys, and keeps the ones it does nothing with —
    // `h`, `l`, `space` and `enter` — out of the app's hands, as the Diff does.
    if (state.tab === "history") {
      const answer = keyHistory(historyTab, input, detail);
      if (answer !== false) return paneAnswer(answer, frame);
    }

    // `tab` moves the keys between the two panes the wide page draws, and does nothing where it
    // draws one: the tabs are the numbers' and `go`/`gh`/`gd`'s. The Diff answers its own `tab`.
    if (input.name === "tab") {
      if (panes(frame.rect.columns)) return tab(state.tab === "overview" ? "history" : "overview");
      return true;
    }

    // With the two panes drawn, `<` and `>` move the split and `=` puts it back to its default. They
    // are the panes' own keys: below `WIDE_COLUMNS`, and on the Diff, they do nothing.
    if (plain && alone && panes(frame.rect.columns)) {
      const answer = dividerKey(splitNow(), input.text, splitRoom(frame), SPLIT_DEFAULT, rememberSplit);
      if (answer !== null) {
        takeSplit(answer.state);
        return true;
      }
    }

    // The Overview's own keys hear a key on their tab alone; below them the page's actions answer on
    // every tab, so the Diff's `L`, `U` and `R` reach them after it has passed on them.
    if (state.tab === "overview" && keyOverview(state, input, rememberWrap)) return true;
    return keyPage(input, frame, pageActions(detail));
  }

  return {
    // The page names the repository it is in, since Home names none and a Link can leave it: the
    // bar says `owner/name#314`, and the app shortens it to `#314` under that repository's own view.
    breadcrumb: () => [`${repo}#${number}`],
    draw,
    key,
    hints: () => keysLine(),
    // What a Debug comment writes of this page: the repository and the Item it is, the tab on screen
    // when it is not the Overview it opens on, and the panes the last draw put there. The page's own
    // focus is the tab it shows, so `f` says only where another pane's box took the keys from it.
    encode: () => ({
      stack: {
        s: "item",
        r: repo,
        n: number,
        ...(state.tab === "overview" ? {} : { tab: state.tab }),
        ...(linksTab.open ? { f: "links" } : {}),
      },
      panes: log.panes(),
    }),
    // While the Links list or `U`'s question holds the page the footer is that line alone, and an
    // Item that is not there says its own; otherwise the page's keys are `hints()` and the app adds
    // the keys every screen answers.
    footer: () =>
      noticeWords(state.notice, deps.clock()) ??
      (state.confirming ? CONFIRM_LINE : composing() ? COMPOSER_LINE : (linksFooter(linksTab) ?? (state.missing ? MISSING_KEYS : null))),
    helpTitle: () => `Keys on the ${TAB_LABEL[state.tab]}`,
    help: () => {
      const sections = state.missing
        ? MISSING_HELP
        : state.tab === "diff" && hasDiff()
          ? DIFF_TAB_HELP
          : state.tab === "history"
            ? historyHelp(panes(state.columns))
            : overviewHelp(panes(state.columns));
      return linksTab.open ? [...sections, ...LINKS_HELP] : sections;
    },
    // Only a screen with an edge to drag takes the mouse: the Overview and History from `WIDE_COLUMNS`
    // up while the Diff is closed, and the Diff's own tree whenever it shows — beside the History too —
    // which `t` hides and a composer covers.
    wantsMouse: () =>
      state.tab === "diff" || diffBeside(state.columns)
        ? diffView !== null && diffView.composer === null && diffView.treeShown
        : panes(state.columns),
  };
}

/** What the Overview's keys move: the body's first line on screen and how far it can go, how many
 * rows a half page is, whether preformatted lines wrap, and how far the code is stepped sideways
 * while they do not. */
export interface OverviewScroll {
  top: number;
  max: number;
  page: number;
  wrap: boolean;
  left: number;
  leftmost: number;
}

/**
 * The Overview's own keys: `j`/`k`, `d`/`u` and `G` scroll the body, `w` turns its wrapping, and
 * `←`/`→` step its code sideways while it does not wrap. False when the key is none of them, so the
 * page goes on to the actions every tab answers.
 */
export function keyOverview(overview: OverviewScroll, input: Key, rememberWrap: (wrap: boolean) => void): boolean {
  const plain = !input.ctrl && !input.alt;
  const scroll = (to: number): true => {
    overview.top = Math.max(0, Math.min(overview.max, to));
    return true;
  };
  if (input.name === "down" || (plain && input.text === "j")) return scroll(overview.top + 1);
  if (input.name === "up" || (plain && input.text === "k")) return scroll(overview.top - 1);
  if ((input.ctrl && input.text === "d") || (plain && input.text === "d")) return scroll(overview.top + overview.page);
  if ((input.ctrl && input.text === "u") || (plain && input.text === "u")) return scroll(overview.top - overview.page);
  if (plain && input.text === "G") return scroll(overview.max);
  // `w` is the Overview's own choice, as the Diff's is, and the Preview shares the one setting: code
  // lines wrap, or are one row each cut at the pane's edge, from then on, and `←`/`→` step them
  // sideways while they do not.
  return keyWrap(overview, input, rememberWrap);
}

/** What the page's own actions act on: the Item the page draws, the footer's last words and the two
 * flags `U` guards and sets, the Links list `L` opens and the rows it lists, and what `o`, `y`, `p`
 * and `R` do. */
export interface PageActions {
  /** The Item the page draws: every action but `R` needs one. */
  detail: ItemDetail | null;
  /** The footer's last words, and the clock they are stamped with; and the two flags `U` reads and
   * sets. */
  state: { notice: Notice | null; updating: boolean; confirming: boolean };
  /** Reads the time, so a notice a key earned leaves the footer once `NOTICE_MS` of it is up. */
  clock: Clock;
  /** The Links list, and the rows of an Item's Links it opens on. */
  links: LinksTab;
  /** The rows `L` lists: read when `L` opens the list, not on every key the page answers. */
  rows: (item: Item) => readonly LinkRow[];
  /** The Item's pin, as the store keeps it. */
  pins: Pick<Store, "isPinned" | "pin" | "unpin">;
  /** GitHub's page for the Item, on `o`; the page's redraw after `p` wrote the pin; and its `R`. */
  open: (url: string) => void;
  redraw: () => void;
  refresh: () => void;
}

/**
 * The page's own actions, which every tab answers: `L` opens the Links list, `U` asks before it
 * writes the branch behind the PR's base, `o` opens the Item on GitHub, `y` copies it, `p` pins the
 * Issue and `R` reloads the page. False when the key is none of them.
 */
export function keyPage(input: Key, frame: Frame, page: PageActions): boolean | Intent {
  const plain = !input.ctrl && !input.alt;
  const alone = input.alone;
  const { detail } = page;
  if (plain && input.text === "L" && alone && detail) return openLinks(page.links, page.rows(detail.item));
  if (plain && input.text === "U" && alone && detail) {
    // Nothing for the branch to catch up on, or no branch at all: the footer says why it wrote
    // nothing, so the key answers on every Item rather than only on the ones it can write.
    if (!behindBase(detail.item, detail.merge)) {
      page.state.notice = noticeOf(page.clock, noBranchWrite(detail.item, detail.merge));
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
function tabLabel(tab: Tab, detail: ItemDetail | null, open: number): string {
  if (detail === null) return TAB_LABEL[tab];
  if (tab === "history") {
    const n = historyCount(detail);
    return n ? `${TAB_LABEL[tab]} · ${n}` : TAB_LABEL[tab];
  }
  if (tab === "diff") return open ? `${TAB_LABEL[tab]} · ${open}` : TAB_LABEL[tab];
  return TAB_LABEL[tab];
}
