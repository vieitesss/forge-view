// The Local branch page: one worktree's file tree, Diff and History, drawn from the read-only local
// git module and the poller's Local branch snapshots. It has no Overview, opens on All changes, and
// reuses the Item page's Diff and History with their own keys.

import { text, type Frame, type Key, type Rect } from "tui";

import type { ChangedFile, Commit } from "../github/index.ts";
import { branchChanges, changedFiles, commitChanges, commitsSince, resolveCommit, type LocalBranch } from "../local/index.ts";
import { commentsOnCommit, notesAsComments, placeNote, WORKING_TREE_ANCHOR, type DiffComment } from "../notes.ts";
import type { Poller } from "../poller/index.ts";
import { localBranchSubject, parseRepo } from "../repo-id.ts";
import {
  coverPanes,
  drawClosedTab,
  drawPane,
  drawPaneMarks,
  drawRail,
  errorNotice,
  paneTitleWords,
  type Notice,
  type TabTitle,
} from "./chrome.ts";
import { composerBox, drawComposer } from "./composer.ts";
import { gChord } from "./chord.ts";
import { dividerKey, dividerMouse, type Divider, type DividerEdge } from "./divider.ts";
import { diffOwns } from "./diff-keys.ts";
import { ALL_CHANGES, ALL_CHANGES_KEY, UNCOMMITTED_KEY, UNPUSHED_KEY, scopeKey, scopeWords, type DiffScope } from "./diff-scope.ts";
import {
  DIFF_HINTS,
  DIFF_SECTIONS,
  DIFF_TREE_SETTING,
  DIFF_TREE_WIDTH_SETTING,
  DIFF_VIEW_SETTING,
  DIFF_WRAP_SETTING,
  createDiffView,
  diffAnswer,
  diffTop,
  drawDiff,
  drawDiffPanes,
  forgetDiff,
  placeBoxes,
  showTree,
  treeColumnsFor,
  type DiffRemembered,
  type DiffView,
} from "./diff-view.ts";
import { boxesOf } from "./diff-notes.ts";
import { paneLog } from "./encode.ts";
import {
  createHistoryTab,
  drawHistory,
  historyToTop,
  keyHistory,
  refreshLocalHistory,
  type HistoryTab,
  type LocalHistoryScope,
} from "./history-tab.ts";
import { markdownLines, type Lay } from "./markdown.ts";
import { noteActions } from "./note-actions.ts";
import { EVERYWHERE, everywhere, type HelpEntry, type HelpSection, type Intent, type PaneIntent, type Screen, type ScreenDeps } from "./screen.ts";
import { isWide, leftColumn, nextPane, pageRect, type WidePane } from "./wide-page.ts";

/** What the Local branch page says while the branch's snapshot or its files are being read. */
const LOADING = "loading…";

/** What the History entry says when neither the pull request's head nor `origin/<branch>` is local. */
const UNPUSHED_MISSING = "PR head not fetched — run git fetch";

/** The History's footer on this page: its keys, without the Item page's thread jump. */
const LOCAL_HISTORY_HINTS = "j k move · d u page · gg G ends · space fold · h l fold/unfold · enter diff";

/** Whether the History pane shows in the left column at `WIDE_COLUMNS` or wider: `shown` or `hidden`. */
export const LOCAL_HISTORY_SETTING = "tui.local.history";

/** The two tabs the page draws, and the focused pane of its wide two-column layout. */
type Tab = "history" | "diff";

/** The poller methods the Local branch page reads: the shared ones plus the Local snapshot and the
 * open branch's fast loop. */
export interface LocalViewDeps extends Omit<ScreenDeps, "poller"> {
  poller: Pick<Poller, "status" | "refreshRepo" | "setOpenLocalBranch" | "localStatus" | "subscribeLocalChanges" | "refreshLocal">;
}

/** One Local branch's page, opened from Home later: the worktree's history, tree and Diff. */
export function openLocalBranch(deps: LocalViewDeps, repo: string, branchName: string): Screen {
  const repoId = parseRepo(repo)?.id ?? repo;
  const subject = localBranchSubject(repo, branchName);
  const store = deps.store;
  const log = paneLog();
  const chord = gChord();
  const lay: Lay = markdownLines();
  const historyTab: HistoryTab = createHistoryTab();
  /** The branch snapshot the page last had from the poller: a branch that becomes clean drops off
   * the poller's list, and the page keeps the last one it drew rather than forgetting where it is. */
  let known: LocalBranch | null = null;
  let branchStamp = "";
  let scope: DiffScope = ALL_CHANGES;
  let tab: Tab = "diff";
  /** The pane with the keys at 150 columns or wider: left History or Files, or the right Diff. */
  let focus: WidePane = "diff";
  /** Whether the left History pane shows at `WIDE_COLUMNS` or wider; `H` flips it. */
  let historyShown = store.setting(LOCAL_HISTORY_SETTING) !== "hidden";
  /** The left column's width as the store remembered it, or null for its share; a drag keeps the
   * live width here until it lets go. */
  let columnWidth = rememberedWidth(store.setting(DIFF_TREE_WIDTH_SETTING));
  /** Whether the mouse holds the left column's edge. */
  let dragging = false;
  let regime: boolean | null = null;
  let columns = 0;
  /** Hands a timed notice to the app. */
  const emitNotice = (notice: Notice): void => {
    deps.emitNotice?.(notice);
  };
  let files: readonly ChangedFile[] | null = null;
  let filesFor = "";
  /** The commit's parent, read with its files, which its old side anchors to. */
  let parentSha: string | null = null;
  let commits: Commit[] = [];
  let localCommits: ReadonlySet<string> = new Set();
  let historyFor = "";
  let loadingFor: string | null = null;
  /** The commit `lastPushed` resolved to, so a branch pushed at its base stays without an Unpushed entry. */
  let pushedSha: string | null = null;
  let loadId = 0;
  let askedLocal = false;
  let stopped = false;
  let diffView: DiffView | null = null;
  let diffStamp = "";
  /** The store revision the Diff's boxes were read at, so another caller's write reaches the Diff. */
  let boxesRevision = "";

  /** The branch's current snapshot from the poller, else the last one the page held. */
  const findBranch = (): LocalBranch | null => {
    const status = deps.poller.localStatus().find((each) => each.repo === repoId);
    const found = status?.branches.find((each) => each.branch === branchName);
    if (found !== undefined) known = found;
    return known;
  };

  const stampOfBranch = (branch: LocalBranch): string =>
    [
      branch.worktreePath,
      branch.head,
      branch.baseSha ?? "",
      branch.lastPushed ?? "",
      branch.lastPushedFallback ? "fallback" : "",
      branch.prHeadMissing ? "missing" : "",
      String(branch.unpushedCount),
      branch.dirty ? "dirty" : "clean",
    ].join("\u0000");

  /** Forgets what was read from disk, and cancels a read still in flight. */
  const invalidate = (): void => {
    files = null;
    filesFor = "";
    parentSha = null;
    historyFor = "";
    loadingFor = null;
    pushedSha = null;
    loadId += 1;
  };

  deps.poller.setOpenLocalBranch({ repo: repoId, branch: branchName });
  const unsubscribe = deps.poller.subscribeLocalChanges((changed) => {
    if (stopped || changed !== repoId) return;
    invalidate();
    deps.redraw();
  });

  /** The Local History scope entries above the commits, from the branch snapshot. */
  const scopesOf = (branch: LocalBranch | null): LocalHistoryScope[] => {
    if (branch === null) return [];
    const scopes: LocalHistoryScope[] = [];
    const pushedAtBase =
      branch.lastPushed !== null &&
      branch.baseSha !== null &&
      (branch.lastPushed === branch.baseSha || pushedSha === branch.baseSha);
    if (branch.prHeadMissing) {
      scopes.push({ kind: "unpushed", key: UNPUSHED_KEY, label: "Unpushed", note: UNPUSHED_MISSING, missing: true });
    } else if (branch.lastPushed !== null && !pushedAtBase) {
      const parts: string[] = [];
      if (branch.unpushedCount > 0) parts.push(`${branch.unpushedCount} ${branch.unpushedCount === 1 ? "commit" : "commits"}`);
      if (branch.dirty) parts.push("uncommitted");
      const label = parts.length === 0 ? "Unpushed" : `Unpushed · ${parts.join(" + ")}`;
      const note = branch.lastPushedFallback ? `vs origin/${branch.branch} (PR head not fetched)` : null;
      scopes.push({ kind: "unpushed", key: UNPUSHED_KEY, label, note, missing: false });
    }
    if (branch.dirty) scopes.push({ kind: "uncommitted", key: UNCOMMITTED_KEY, label: "Uncommitted", note: null, missing: false });
    return scopes;
  };

  /** The Diff's title for a scope: All changes, the Local scopes' own words, or a commit's. */
  const titleWords = (branch: LocalBranch | null): string => {
    const unpushed = branch?.lastPushedFallback === true ? `vs origin/${branch.branch} (PR head not fetched)` : "Unpushed";
    return scopeWords(scope, "All changes", { unpushed, uncommitted: "Uncommitted" });
  };

  /** The changed files of one scope, read through the local git module. */
  async function readFiles(branch: LocalBranch, scopeNow: DiffScope): Promise<readonly ChangedFile[]> {
    if (scopeNow.kind === "all") {
      const read = await branchChanges(branch.worktreePath, branch.baseSha);
      if (!read.ok) throw new Error(read.error.message);
      return read.value;
    }
    if (scopeNow.kind === "unpushed") {
      if (branch.lastPushed === null) return [];
      const read = await changedFiles(branch.worktreePath, branch.lastPushed, null);
      if (!read.ok) throw new Error(read.error.message);
      return read.value;
    }
    if (scopeNow.kind === "uncommitted") {
      const read = await changedFiles(branch.worktreePath, "HEAD", null);
      if (!read.ok) throw new Error(read.error.message);
      return read.value;
    }
    const read = await commitChanges(branch.worktreePath, scopeNow.commit.oid);
    if (!read.ok) throw new Error(read.error.message);
    return read.value;
  }

  /** Reads the current scope's files and the branch's History in one pass, keeping only the latest
   * pass when a scope change, a poll or a key replaces it. */
  async function load(branch: LocalBranch, wanted: DiffScope, wantFiles: boolean, wantHistory: boolean, id: number): Promise<void> {
    const wantedFilesFor = `${stampOfBranch(branch)}|${scopeKey(wanted)}`;
    const wantedHistoryFor = stampOfBranch(branch);
    let failure: string | null = null;
    try {
      const [nextFiles, nextParent, nextCommits, nextUnpushed, nextPushed] = await Promise.all([
        wantFiles
          ? readFiles(branch, wanted).catch((error: unknown): undefined => {
              failure ??= wordsOf(error);
              return undefined;
            })
          : undefined,
        wantFiles && wanted.kind === "commit"
          ? resolveCommit(branch.worktreePath, `${wanted.commit.oid}^`).catch((error: unknown): undefined => {
              failure ??= wordsOf(error);
              return undefined;
            })
          : undefined,
        wantHistory
          ? commitsSince(branch.worktreePath, branch.baseSha).catch((error: unknown): undefined => {
              failure ??= wordsOf(error);
              return undefined;
            })
          : undefined,
        wantHistory
          ? (branch.lastPushed === null
              ? commitsSince(branch.worktreePath, null)
              : commitsSince(branch.worktreePath, branch.lastPushed)
            ).catch((error: unknown): undefined => {
              failure ??= wordsOf(error);
              return undefined;
            })
          : undefined,
        branch.lastPushed !== null
          ? resolveCommit(branch.worktreePath, branch.lastPushed).catch((error: unknown): undefined => {
              failure ??= wordsOf(error);
              return undefined;
            })
          : undefined,
      ]);
      if (stopped || id !== loadId) return;
      if (wantFiles) {
        files = nextFiles ?? [];
        parentSha = nextParent?.ok === true ? nextParent.value : null;
        filesFor = wantedFilesFor;
      }
      pushedSha = nextPushed?.ok === true ? nextPushed.value : null;
      if (wantHistory) {
        commits = nextCommits?.ok === true ? nextCommits.value : [];
        localCommits = new Set(nextUnpushed?.ok === true ? nextUnpushed.value.map((commit) => commit.oid) : []);
        historyFor = wantedHistoryFor;
      }
      if (failure !== null) emitNotice(errorNotice(deps.clock, `could not read changes: ${failure}`));
    } catch (error: unknown) {
      if (stopped || id !== loadId) return;
      if (wantFiles) filesFor = wantedFilesFor;
      if (wantHistory) historyFor = wantedHistoryFor;
      emitNotice(errorNotice(deps.clock, `could not read changes: ${wordsOf(error)}`));
    }
    loadingFor = null;
    deps.redraw();
  }

  /** Starts a read when the branch snapshot, the scope or a local change left what the page shows
   * stale. Nothing starts twice for the same thing. */
  function ensureLoaded(branch: LocalBranch | null): void {
    if (branch === null) {
      if (!askedLocal) {
        askedLocal = true;
        void deps.poller.refreshLocal();
      }
      return;
    }
    const stamp = stampOfBranch(branch);
    if (stamp !== branchStamp) {
      branchStamp = stamp;
      invalidate();
    }
    const wantFiles = filesFor !== `${stamp}|${scopeKey(scope)}`;
    const wantHistory = historyFor !== stamp;
    if (!wantFiles && !wantHistory) return;
    const target = `${stamp}|${scopeKey(scope)}`;
    if (loadingFor === target) return;
    loadingFor = target;
    const id = ++loadId;
    void load(branch, scope, wantFiles, wantHistory, id);
  }

  /** The Anchor a Note's right side takes on this scope: the working tree, or the commit itself. */
  const headAnchorFor = (): string => (scope.kind === "commit" ? scope.commit.oid : WORKING_TREE_ANCHOR);

  /** The Anchor a Note's old side takes on this scope: the commit's parent, the merge-base, the last
   * pushed sha or HEAD. Null where the scope has no old-side commit to anchor to. */
  const oldAnchorFor = (branch: LocalBranch, parent: string | null): string | null => {
    if (scope.kind === "commit") return parent;
    if (scope.kind === "all") return branch.baseSha;
    if (scope.kind === "unpushed") return pushedSha;
    return branch.head;
  };

  /** The Notes placed against this scope's files: a commit's own Diff leaves outdated Notes out, and
   * a working-tree scope lists them in the Outdated section as the pull request's whole Diff does. */
  const commentsFor = (branch: LocalBranch, shown: readonly ChangedFile[], parent: string | null): DiffComment[] => {
    if (scope.kind === "commit") return commentsOnCommit(store, subject, shown, parent);
    const oldAnchor = oldAnchorFor(branch, parent) ?? "";
    const changed = [...shown];
    return notesAsComments(store, subject, true, (note) => placeNote(note, changed, oldAnchor) === "inline");
  };

  const diffNotes = noteActions(store, subject, () => store.trackedRepositories().includes(repoId));

  /** The Diff's view of this scope's files, rebuilt only when the scope, the head, the anchors or the
   * files move; its own choices are remembered the way the Item page remembers them. */
  function diffFor(branch: LocalBranch, shown: readonly ChangedFile[]): DiffView {
    const parent = scope.kind === "commit" ? parentSha : null;
    const head = headAnchorFor();
    const oldAnchor = oldAnchorFor(branch, parent);
    const stamp = `${scopeKey(scope)}\u0000${branch.head}\u0000${head}\u0000${oldAnchor ?? ""}\u0000${shown
      .map((file) => `${file.path}\u0000${file.additions}\u0000${file.deletions}\u0000${file.patch ?? ""}`)
      .join("\u0001")}`;
    const revision = store.revision();
    if (diffView !== null && stamp === diffStamp) {
      if (revision !== boxesRevision) {
        placeBoxes(diffView, boxesOf(commentsFor(branch, shown, parent)));
        boxesRevision = revision;
      }
      return diffView;
    }
    const remembered: DiffRemembered =
      diffView === null
        ? {
            view: store.setting(DIFF_VIEW_SETTING),
            tree: store.setting(DIFF_TREE_SETTING),
            wrap: store.setting(DIFF_WRAP_SETTING),
            width: store.setting(DIFF_TREE_WIDTH_SETTING),
          }
        : {
            view: diffView.split === null ? null : diffView.split ? "split" : "stacked",
            tree: diffView.treeShown ? "shown" : "hidden",
            wrap: diffView.wrap ? "on" : "off",
            width: diffView.treeWidth === null ? null : String(diffView.treeWidth),
          };
    diffView = createDiffView(scope, shown, {
      remembered,
      remember: (key, value) => store.putSetting(key, value),
      repo: branch.repository,
      commit: scope.kind === "commit" ? scope.commit.oid : branch.head,
      comments: commentsFor(branch, shown, parent),
      head,
      oldAnchor,
      notes: diffNotes,
    });
    diffStamp = stamp;
    boxesRevision = revision;
    return diffView;
  }

  /** Whether the Files pane exists on this branch: the page has a snapshot and its files. */
  const hasFilesPane = (): boolean => findBranch() !== null;

  /** Whether the Files pane exists and shows: a branch's, and the store's choice unless the owner
   * toggled the tree's own key, which shares the setting. */
  const filesPaneShown = (): boolean =>
    hasFilesPane() && (diffView !== null ? diffView.treeShown : store.setting(DIFF_TREE_SETTING) !== "hidden");

  /** Whether the left column shows a pane or a fold rather than the rail. */
  const columnShown = (): boolean => historyShown || filesPaneShown();

  /** The left column's width as it stands: a drag's live width, else the store's `tui.diff.treeWidth`. */
  const columnWidthNow = (): number | null =>
    dragging ? columnWidth : rememberedWidth(store.setting(DIFF_TREE_WIDTH_SETTING));

  /** The setting string the left column's width is read from. */
  const widthSetting = (): string | null => {
    const width = columnWidthNow();
    return width === null ? null : String(width);
  };

  /** How many columns the page has between its margins. */
  const pageColumns = (frame: Frame): number => Math.max(0, frame.rect.columns - 2);

  /** What the divider is told of this frame: the left width as drawn, its clamp, and the blank
   * column it stands in. */
  const columnRoom = (frame: Frame): DividerEdge => {
    const width = pageColumns(frame);
    const drawn = treeColumnsFor(width, widthSetting());
    return {
      drawn,
      clamp: (next) => treeColumnsFor(width, String(next)),
      edge: frame.rect.x + 1 + drawn,
    };
  };

  /** What the store keeps of the left column's width: one column count or its own share (`""`). */
  const rememberWidth = (width: number | null): void => {
    columnWidth = width;
    store.putSetting(DIFF_TREE_WIDTH_SETTING, width === null ? "" : String(width));
    if (diffView !== null) diffView.treeWidth = width;
  };

  /** Puts the keys on the pane `to`: the right pane is the Diff's patch, Files is its tree, and
   * History keeps the Diff's own focus where it was. */
  const setFocus = (to: WidePane): void => {
    focus = to;
    if (diffView === null) return;
    if (to === "files") diffView.focus = "tree";
    else if (to === "diff") diffView.focus = "diff";
  };

  /** Shows or hides the left History pane, remembering the choice; hiding the pane with the keys
   * puts them on the right pane. */
  const setHistoryShown = (shown: boolean): void => {
    if (historyShown === shown) return;
    historyShown = shown;
    store.putSetting(LOCAL_HISTORY_SETTING, shown ? "shown" : "hidden");
    if (!shown && focus === "history") setFocus("diff");
  };

  /** Shows or hides the left Files pane, remembering the choice in the Diff's own setting; hiding
   * the pane with the keys puts them on the right pane. */
  const setFilesShown = (shown: boolean): void => {
    if (!hasFilesPane() || filesPaneShown() === shown) return;
    store.putSetting(DIFF_TREE_SETTING, shown ? "shown" : "hidden");
    if (diffView !== null) diffView.treeShown = shown;
    if (!shown && focus === "files") setFocus("diff");
    if (!shown && diffView !== null && diffView.focus === "tree") diffView.focus = "diff";
  };

  /** Moves the left column's width: a drag on the rail's absent edge moves nothing, and a drag the
   * column loses ends where it does. */
  function mouseKey(input: Key, frame: Frame): boolean {
    if (!isWide(frame.rect.columns) || !columnShown()) return false;
    const room = columnRoom(frame);
    const held: Divider = { width: columnWidthNow(), dragging };
    const answer = dividerMouse(held, input, room, rememberWidth);
    if (answer === null) return false;
    columnWidth = answer.state.width;
    dragging = answer.state.dragging;
    if (diffView !== null) diffView.treeWidth = answer.state.width;
    return answer.answered;
  }

  /** Carries the narrow page's tab into the two-column layout when it widens. */
  const syncFromNarrow = (): void => {
    setFocus(tab === "history" ? "history" : "diff");
  };

  /** Carries the two-column layout's focused pane back to the one-tab page when it narrows. */
  const syncToNarrow = (): void => {
    tab = focus === "history" ? "history" : "diff";
    if (diffView !== null) {
      if (focus === "files") diffView.focus = "tree";
      else if (focus === "diff") diffView.focus = "diff";
    }
    chord.forget();
  };

  /** Carries the page's state across the 150-column line when a frame or a key arrives on the other
   * side of it. */
  const alignRegime = (wide: boolean): void => {
    if (regime === wide) return;
    if (regime !== null) {
      if (wide) syncFromNarrow();
      else syncToNarrow();
    }
    regime = wide;
  };

  /** Puts the keys on the left pane, showing it when hidden; the right pane does not move. */
  const focusLeft = (to: "history" | "files"): true => {
    if (to === "files" && !hasFilesPane()) return true;
    if (to === "history") setHistoryShown(true);
    else setFilesShown(true);
    setFocus(to);
    chord.forget();
    return true;
  };

  /** Puts the keys on the right Diff pane without changing the left column. */
  const focusRight = (): true => {
    setFocus("diff");
    chord.forget();
    return true;
  };

  /** Takes a scope from History or `a`, opening the Diff on a narrow terminal where only one tab
   * shows, and keeping the History's keys while the wide page draws both panes. */
  function chooseScope(next: DiffScope): true {
    if (scopeKey(next) !== scopeKey(scope)) {
      scope = next;
      files = null;
      filesFor = "";
      parentSha = null;
      loadingFor = null;
      loadId += 1;
      if (diffView !== null) diffView.selection = null;
    }
    historyTab.activeKey = scopeKey(next);
    if (tab === "history" && !isWide(columns)) tab = "diff";
    chord.forget();
    forgetDiff(diffView);
    return true;
  }

  const paneAnswer = (answer: boolean | PaneIntent, frame: Frame): boolean | Intent => {
    if (typeof answer === "boolean") return answer;
    if (answer.kind === "scope") return chooseScope(answer.scope);
    if (answer.kind === "open") {
      deps.open(answer.url);
      return true;
    }
    if (answer.kind === "push") return false;
    frame.copy(answer.url);
    return { kind: "copied", url: answer.url };
  };

  const answerDiff = (view: DiffView, input: Key, frame: Frame): boolean | Intent =>
    diffAnswer(view, input, frame, { clock: deps.clock, notice: emitNotice, answer: paneAnswer });

  const titleOf = (which: Tab | "files", branch: LocalBranch | null, wide = false): TabTitle => {
    if (which === "files") return { number: "4", words: "Files" };
    return {
      number: which === "history" ? "2" : "3",
      words:
        which === "history"
          ? `History · ${scopesOf(branch).length + commits.length}`
          : wide
            ? "Diff"
            : titleWords(branch),
    };
  };

  const pageKeys = (wide: boolean, column = false): HelpSection => {
    const entries: HelpEntry[] = [
      [wide ? "1 2 3 4" : "2 3 4", wide ? "right pane 1/3, left pane 2/4" : "History / Diff / Files"],
      ["go gh gd gf", wide ? "the same panes" : "the same tabs"],
      ["a", "show All changes in the Diff"],
    ];
    if (wide) {
      entries.splice(
        2,
        0,
        ["tab / shift+tab", "walk the History, Files and right pane"],
        ["H", "show or hide the History pane (remembered)"],
        ["F", "show or hide the Files pane (remembered)"],
      );
      if (column) entries.splice(5, 0, ["< > =", "resize the left column / reset its share (remembered)"]);
    }
    return { name: "Local branch page", entries };
  };

  const diffHelp = (wide: boolean, column = false): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move in the tree, scroll the diff", "first / last row or line", { back: "q esc" }) },
    pageKeys(wide, column),
    ...DIFF_SECTIONS,
  ];

  const historyHelp = (wide: boolean, column = false): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move between entries", "first / last entry", { back: "q esc" }) },
    pageKeys(wide, column),
    {
      name: "History",
      entries: [
        ["enter", "show All changes, Unpushed, Uncommitted or the commit in the Diff"],
        ["space", "fold or unfold the entry (a commit and All changes are one line)"],
        ["h l", "fold / unfold the entry"],
        ["o / y", "open / copy the entry on GitHub"],
      ],
    },
  ];

  /** Draws the page and returns no corner: the data is the local clone, not a GitHub read. */
  function draw(frame: Frame, body: Rect): string | null {
    const { styles, theme } = frame;
    const now = deps.clock();
    log.clear();
    columns = body.columns;
    const wide = isWide(body.columns);
    alignRegime(wide);
    const branch = findBranch();
    ensureLoaded(branch);
    if (branch !== null) {
      historyTab.activeKey = scopeKey(scope);
      refreshLocalHistory(historyTab, { scopes: scopesOf(branch), commits, localCommits });
    }
    const muted = styles.style(theme.muted);
    const rect = pageRect(frame, body);
    if (!wide || !columnShown()) dragging = false;
    if (diffView !== null && wide) diffView.dragging = false;
    const bottom = body.y + body.rows;

    const loading = (pane: Rect): void => {
      if (pane.rows <= 0) return;
      text(frame, pane.x, pane.y, LOADING, muted, pane);
      log.line(LOADING);
    };

    /** Draws a pane titled with a tab's title, holding the one word it says while its data is not
     * there. */
    const wordPane = (name: string, box: Rect, title: TabTitle, word: string, focused: boolean, hint: string): void => {
      const border = paneTitleWords(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open(name, box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title, hint, focused }) : box;
      if (inner.rows > 0 && inner.columns > 0) {
        text(frame, inner.x, inner.y, word, muted, inner);
        log.line(word);
      }
    };

    const folded = (line: Rect, which: Tab | "files", wideLayout: boolean): void => {
      if (line.rows <= 0) return;
      const title = titleOf(which, branch, wideLayout);
      drawClosedTab(frame, line, title);
      const name = which === "history" ? "hist" : which === "files" ? "tree" : "diff";
      log.open(name, line, { t: paneTitleWords(title) });
    };

    const openHistory = (box: Rect, focused: boolean): void => {
      const title = titleOf("history", branch, wide);
      const border = paneTitleWords(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open("hist", box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title: border, hint: title.number, focused }) : box;
      if (branch === null) {
        loading(inner);
        return;
      }
      const marks = drawHistory(historyTab, frame, inner, focused, now, lay, log);
      if (roomy) drawPaneMarks(frame, box, { title: border, ...marks });
    };

    const openDiffTab = (box: Rect, focused: boolean, wideLayout: boolean, treeBox: Rect | null): void => {
      const title = titleOf("diff", branch, wideLayout);
      if (branch === null || files === null) {
        wordPane("diff", box, title, LOADING, wideLayout ? focus === "diff" : focused, title.number);
        return;
      }
      if (box.rows <= 0) return;
      const view = diffFor(branch, files);
      if (wideLayout) {
        if (focus === "files") view.focus = "tree";
        else if (focus === "diff") view.focus = "diff";
      }
      // The composer stands over the Diff pane and takes every key: the panes under it give up the
      // border that says the keys are theirs. A pane too small for the box closes it here, before the
      // footer offers keys that could not be typed in.
      const writing = view.composer === null ? null : composerBox(box);
      if (view.composer !== null && writing === null) view.composer = null;
      if (writing) coverPanes(frame);
      if (wideLayout) drawDiffPanes(frame, { area: box, tree: treeBox, patch: box }, view, theme, now, title, log, focused);
      else drawDiff(frame, box, view, theme, now, title, log, focused);
      if (writing !== null && view.composer !== null) drawComposer(frame, writing, view.composer, "", log);
    };

    if (wide) {
      if (!historyShown && focus === "history") setFocus("diff");
      if (!filesPaneShown() && focus === "files") setFocus("diff");
      const hasFiles = branch !== null;
      const filesState = !hasFiles ? "absent" : filesPaneShown() ? "shown" : "folded";
      const layout = leftColumn(rect, {
        width: treeColumnsFor(rect.columns, widthSetting()),
        history: historyShown ? "shown" : "folded",
        files: filesState,
        focus,
      });
      const bothLeft = historyShown && hasFiles && filesPaneShown();
      const shortFold = bothLeft && rect.rows < 6;
      const historyFolded = !historyShown || (shortFold && focus === "files");
      const filesFolded = !hasFiles || !filesPaneShown() || (shortFold && focus !== "files");
      // The composer covers every pane on the left too, so mark them covered before any is drawn.
      if (branch !== null && files !== null) {
        const view = diffFor(branch, files);
        const writing = view.composer === null ? null : composerBox(layout.right);
        if (view.composer !== null && writing === null) view.composer = null;
        if (writing) coverPanes(frame);
      }
      if (layout.rail !== null) drawRail(frame, layout.rail, hasFiles ? ["H", "F"] : ["H"]);
      if (layout.history !== null) {
        if (historyFolded) folded(layout.history, "history", true);
        else openHistory(layout.history, focus === "history");
      }
      let treeRect: Rect | null = null;
      if (layout.files !== null) {
        if (filesFolded) folded(layout.files, "files", true);
        else if (files === null) wordPane("tree", layout.files, titleOf("files", branch, true), LOADING, focus === "files", "4");
        else treeRect = layout.files;
      }
      openDiffTab(layout.right, focus === "diff" || focus === "files", true, treeRect);
      return null;
    }

    // Below 150 columns one tab shows at a time, as it always has.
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
      if (line < bottom) folded({ x: rect.x, y: line, columns: rect.columns, rows: 1 }, which, false);
      line += 1;
    }
    if (tab === "diff") openDiffTab(spot, true, false, null);
    else openHistory(spot, true);
    return null;
  }

  /** Whether the Note composer over the Diff holds the page. */
  const composing = (): boolean =>
    diffView !== null && diffView.composer !== null && (isWide(columns) || tab === "diff");

  /** The page's keys: the Diff's on its tab, the History's on its, the page's two tabs and `a`, and
   * the `g` chords both panes share. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const alone = input.alone;
    const branch = findBranch();
    ensureLoaded(branch);
    columns = frame.rect.columns;
    const wide = isWide(columns);
    alignRegime(wide);
    if (wide) {
      if (!historyShown && focus === "history") setFocus("diff");
      if (!filesPaneShown() && focus === "files") setFocus("diff");
    }

    // The composer stands over the whole pane and takes every key, the page's numbers, `a`, `R`
    // and `g` chords included, so nothing typed into a Note's body moves the page under it.
    if (composing() && diffView !== null) {
      return answerDiff(branch !== null && files !== null ? diffFor(branch, files) : diffView, input, frame);
    }

    // A pending Note delete holds the patch: the page's keys and chords cancel the question through
    // the Diff instead of leaving it behind.
    if ((wide || tab === "diff") && diffView !== null && diffView.deleting !== null) {
      return answerDiff(branch !== null && files !== null ? diffFor(branch, files) : diffView, input, frame);
    }

    if (input.name === "mouse") {
      if (wide) return mouseKey(input, frame);
      if (diffView === null) return false;
      return tab === "diff" && diffView.treeShown ? answerDiff(diffView, input, frame) : false;
    }

    const tabTo = (to: Tab): true => {
      tab = to;
      chord.forget();
      forgetDiff(diffView);
      return true;
    };
    /** Opens or selects the Diff tab and gives the keys to `pane`: the Files tree or the patch. */
    const openDiffPane = (pane: "files" | "patch"): true => {
      tabTo("diff");
      const view = branch !== null && files !== null ? diffFor(branch, files) : diffView;
      if (pane === "files") {
        if (view !== null) showTree(view);
        else store.putSetting(DIFF_TREE_SETTING, "shown");
      } else if (view !== null) view.focus = "diff";
      return true;
    };

    const answer = chord.feed(input);
    if (answer === "held") {
      forgetDiff(diffView);
      return true;
    }
    if (answer === "gg") {
      if (wide) {
        if (focus === "history") {
          historyToTop(historyTab);
          return true;
        }
        if (branch !== null && files !== null) return diffTop(diffFor(branch, files));
        return true;
      }
      if (tab === "diff" && diffView !== null) return diffTop(diffView);
      historyToTop(historyTab);
      return true;
    }
    if (answer === "second") {
      if (wide) {
        if (plain && input.text === "h") return focusLeft("history");
        if (plain && input.text === "d") return focusRight();
        if (plain && input.text === "f") return focusLeft("files");
        if (plain && input.text === "o") return focusRight();
      } else {
        if (plain && input.text === "h") return tabTo("history");
        if (plain && input.text === "d") return openDiffPane("patch");
        if (plain && input.text === "f") return openDiffPane("files");
        if (plain && input.text === "o") return true;
      }
    }

    if (wide) {
      if (plain && input.text === "1") return focusRight();
      if (plain && input.text === "2") return focusLeft("history");
      if (plain && input.text === "3") return focusRight();
      if (plain && input.text === "4") return focusLeft("files");
      if (plain && alone && input.text === "H") {
        setHistoryShown(!historyShown);
        return true;
      }
      if (plain && alone && input.text === "F") {
        if (branch !== null) setFilesShown(!filesPaneShown());
        return true;
      }
    } else {
      if (plain && input.text === "1") return true;
      if (plain && input.text === "2") return tabTo("history");
      if (plain && input.text === "3") return openDiffPane("patch");
      if (plain && input.text === "4") return openDiffPane("files");
    }
    if (plain && alone && input.text === "R") {
      invalidate();
      void deps.poller.refreshLocal();
      deps.redraw();
      return true;
    }

    const deleting = diffView !== null && diffView.deleting !== null;
    if (plain && alone && input.text === "a" && !deleting) {
      if (diffView !== null) diffView.selection = null;
      chord.forget();
      forgetDiff(diffView);
      return chooseScope(ALL_CHANGES);
    }
    // One width for the left column, moved by `<`, `>` and `=` whenever the column shows, whatever
    // pane has the keys. The rail has no divider.
    if (wide && plain && alone && input.text !== "" && "< > =".includes(input.text) && columnShown()) {
      const answer = dividerKey(
        { width: columnWidthNow(), dragging: false },
        input.text,
        columnRoom(frame),
        null,
        rememberWidth,
      );
      if (answer !== null) {
        columnWidth = answer.state.width;
        if (diffView !== null) diffView.treeWidth = answer.state.width;
        return true;
      }
    }

    // `tab` walks the drawn panes History, Files and the right pane, skipping the hidden ones;
    // Shift+Tab walks the same ring backwards.
    if (input.name === "tab" && wide) {
      const drawn: WidePane[] = [
        ...(historyShown ? (["history"] as const) : []),
        ...(filesPaneShown() ? (["files"] as const) : []),
        "diff",
      ];
      const next = nextPane(drawn, focus, input.shift);
      if (next !== focus) {
        setFocus(next);
        chord.forget();
      }
      return true;
    }

    if (wide) {
      if (focus === "history") {
        const answered = keyHistory(historyTab, input, null);
        if (answered !== false) return paneAnswer(answered, frame);
      } else if (focus === "files") {
        if (branch !== null && files !== null) {
          const view = diffFor(branch, files);
          view.focus = "tree";
          const answered = answerDiff(view, input, frame);
          // `enter`/`l` on a file moves the Diff's focus to its patch: the right pane shows the Diff
          // at that file and the keys are there; moving in the tree never leaves Files.
          if (focus === "files" && (view.focus as string) === "diff") {
            focus = "diff";
            chord.forget();
          }
          if (answered !== false) return answered;
        }
        if (diffOwns(input)) return true;
      } else if (focus === "diff") {
        if (branch !== null && files !== null) {
          const view = diffFor(branch, files);
          view.focus = "diff";
          const answered = answerDiff(view, input, frame);
          if (answered !== false) return answered;
        }
        if (diffOwns(input)) return true;
      }
      return false;
    }

    if (tab === "diff") {
      if (branch !== null && files !== null) {
        const answered = answerDiff(diffFor(branch, files), input, frame);
        if (answered !== false) return answered;
      }
      if (diffOwns(input)) return true;
    }

    if (tab === "history") {
      const answered = keyHistory(historyTab, input, null);
      if (answered !== false) return paneAnswer(answered, frame);
    }

    if (input.name === "tab") return true;
    return false;
  }

  return {
    breadcrumb: () => [repo, branchName],
    draw,
    key,
    hints: () =>
      isWide(columns)
        ? focus === "history"
          ? LOCAL_HISTORY_HINTS
          : DIFF_HINTS
        : tab === "diff"
          ? DIFF_HINTS
          : LOCAL_HISTORY_HINTS,
    encode: () => {
      const wide = isWide(columns);
      const narrowHistory = !wide && tab === "history";
      const focused = wide && (focus === "history" || focus === "files") ? focus : null;
      return {
        stack: {
          s: "local",
          r: repo,
          b: branchName,
          ...(narrowHistory ? { tab: "history" } : {}),
          ...(focused === null ? {} : { f: focused }),
          ...(scopeKey(scope) === ALL_CHANGES_KEY ? {} : { scope: scopeKey(scope) }),
        },
        panes: log.panes(),
      };
    },
    helpTitle: () => {
      if (isWide(columns)) return `Keys on the ${focus === "history" ? "History" : focus === "files" ? "Files" : "Diff"}`;
      return `Keys on the ${tab === "diff" ? "Diff" : "History"}`;
    },
    help: () => {
      const wide = isWide(columns);
      const column = columnShown();
      if (wide) return focus === "history" ? historyHelp(true, column) : diffHelp(true, column);
      return tab === "diff" ? diffHelp(false) : historyHelp(false);
    },
    wantsMouse: () =>
      isWide(columns) ? columnShown() : tab === "diff" && diffView !== null && diffView.treeShown,
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      deps.poller.setOpenLocalBranch(null);
    },
  };
}

/** A stored count of columns, or null when the value is none: no number, or not one at all. */
const rememberedWidth = (value: string | null): number | null =>
  typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : null;

/** The error message a read or a store throws, as the notice says it. */
const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
