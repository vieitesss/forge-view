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
  drawClosedTab,
  drawPane,
  drawPaneMarks,
  errorNotice,
  splitPanes,
  titleLine,
  type Notice,
  type TabTitle,
} from "./chrome.ts";
import { gChord } from "./chord.ts";
import { dividerKey, dividerMouse, type Divider, type DividerRoom } from "./divider.ts";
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
  focusPatch,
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
import { historyBesideColumns, isWide, nextPane, pageRect, type WidePane } from "./wide-page.ts";

/** What the Local branch page says while the branch's snapshot or its files are being read. */
const LOADING = "loading…";

/** What the History entry says when neither the pull request's head nor `origin/<branch>` is local. */
const UNPUSHED_MISSING = "PR head not fetched — run git fetch";

/** The History's footer on this page: its keys, without the Item page's thread jump. */
const LOCAL_HISTORY_HINTS = "j k move · d u page · gg G ends · space fold · h l fold/unfold · enter diff";

/** Whether the History shows beside the Diff at `WIDE_COLUMNS` or wider: `shown` or `hidden`. */
export const LOCAL_HISTORY_SETTING = "tui.local.history";

/** The History pane's columns beside the Diff; nothing under it is its share of the Diff's tree. */
export const LOCAL_HISTORY_WIDTH_SETTING = "tui.local.historyWidth";

/** The History's least columns, and the Diff's own tree plus patch's least columns, with the gap. */
const HISTORY_MIN = 20;
const DIFF_MIN = 61;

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
  /** Whether the side History pane shows at `WIDE_COLUMNS` or wider; `H` flips it. */
  let historyShown = store.setting(LOCAL_HISTORY_SETTING) !== "hidden";
  /** The History pane's columns as `<`, `>` and the mouse last left them; null follows the Diff's tree
   * share. The draw keeps it within what the two panes need. */
  let historyWidth = rememberedColumns(store.setting(LOCAL_HISTORY_WIDTH_SETTING));
  /** Where the last draw put the page: what the width's keys and the mouse measure the split against. */
  let pageArea: Rect | null = null;
  /** Whether the mouse holds the edge between the Diff and the History. */
  let historyDragging = false;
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
    const beside = isWide(columns);
    if (tab === "history" && !beside) tab = "diff";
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

  const titleOf = (which: Tab, branch: LocalBranch | null): TabTitle => ({
    number: which === "history" ? "2" : "3",
    words: which === "history" ? `History · ${scopesOf(branch).length + commits.length}` : titleWords(branch),
  });

  /** The History's columns out of a page `columns` wide: the owner's width within the room the Diff
   * keeps, or the share the Diff's tree gives it until they set one. */
  const historyColumns = (columns: number, width: number | null): number => {
    const share =
      width ?? historyBesideColumns(columns, (diff) => treeColumnsFor(diff, store.setting(DIFF_TREE_WIDTH_SETTING)));
    return Math.max(HISTORY_MIN, Math.min(columns - 1 - DIFF_MIN, share));
  };

  /** The split as the divider holds it: the Diff's own columns, which `<`, `>` and the mouse move. */
  const historyDivider = (area: Rect): Divider => ({
    width: historyWidth === null ? null : area.columns - 1 - historyColumns(area.columns, historyWidth),
    dragging: historyDragging,
  });

  /** What the divider is told of this frame: the Diff's columns as drawn, and the room the History
   * and the Diff keep each other. */
  const historyRoom = (area: Rect): DividerRoom => {
    const diff = (width: number | null): number => area.columns - 1 - historyColumns(area.columns, width);
    return { drawn: diff(historyWidth), clamp: (width) => diff(area.columns - 1 - width) };
  };

  /** Takes the divider's answer as the page's width: the Diff's columns become the History's. */
  const takeHistoryWidth = (area: Rect, next: Divider): void => {
    historyDragging = next.dragging;
    historyWidth = next.width === null ? null : area.columns - 1 - next.width;
  };

  /** What the store keeps of the width: the History's columns, or the empty value for its share. */
  const rememberHistoryWidth = (area: Rect, diffWidth: number | null): void => {
    const width = diffWidth === null ? null : area.columns - 1 - diffWidth;
    store.putSetting(LOCAL_HISTORY_WIDTH_SETTING, width === null ? "" : String(width));
  };

  /** `<`, `>` and `=` on the History beside the Diff: four columns off the Diff (so four more for the
   * History), four more for the Diff, or `=` back to its share. The Diff's own keys keep `<`, `>` and
   * `=` while it holds the keys, so they are the History's only there. */
  function historyWidthKey(text: string): boolean {
    const area = pageArea;
    if (area === null || !isWide(columns) || !historyShown || tab !== "history") return false;
    const answer = dividerKey(historyDivider(area), text, historyRoom(area), null, (width) =>
      rememberHistoryWidth(area, width),
    );
    if (answer === null) return false;
    takeHistoryWidth(area, answer.state);
    return answer.answered;
  }

  /** The mouse on the edge between the Diff and the History: the left button on the blank column
   * between the two panes takes the drag, a drag moves the split, and letting go remembers the width. */
  function historyMouse(input: Key): boolean {
    const area = pageArea;
    if (area === null || !isWide(columns) || !historyShown) return false;
    const width = historyColumns(area.columns, historyWidth);
    const { edge } = splitPanes(area, [Math.max(0, area.columns - 1 - width), -100]);
    const answer = dividerMouse(historyDivider(area), input, { ...historyRoom(area), edge }, (width) =>
      rememberHistoryWidth(area, width),
    );
    if (answer === null) return false;
    takeHistoryWidth(area, answer.state);
    return answer.answered;
  }

  const pageKeys = (wide: boolean, history = false): HelpSection => {
    const entries: HelpEntry[] = [
      ["2 3 4", "History / Diff / Files"],
      ["gh gd gf", "History / Diff / Files"],
      ["a", "show All changes in the Diff"],
    ];
    if (wide) {
      entries.splice(
        2,
        0,
        ["tab / shift+tab", "walk the Files, Diff and History"],
        ["H", "show or hide the History pane (remembered)"],
      );
      if (history) entries.splice(4, 0, ["< > =", "resize the History pane / reset its share (remembered)"]);
    }
    return { name: "Local branch page", entries };
  };

  const diffHelp = (wide: boolean): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move in the tree, scroll the diff", "first / last row or line", { back: "q esc" }) },
    pageKeys(wide),
    ...DIFF_SECTIONS,
  ];

  const historyHelp = (wide: boolean): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move between entries", "first / last entry", { back: "q esc" }) },
    pageKeys(wide, true),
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
    const branch = findBranch();
    ensureLoaded(branch);
    if (branch !== null) {
      historyTab.activeKey = scopeKey(scope);
      refreshLocalHistory(historyTab, { scopes: scopesOf(branch), commits, localCommits });
    }
    const muted = styles.style(theme.muted);
    const rect = pageRect(frame, body);
    pageArea = rect;
    const wide = isWide(body.columns);
    if (!wide || !historyShown) historyDragging = false;
    const bottom = body.y + body.rows;

    const loading = (pane: Rect): void => {
      if (pane.rows <= 0) return;
      text(frame, pane.x, pane.y, LOADING, muted, pane);
      log.line(LOADING);
    };

    const folded = (line: Rect, which: Tab): void => {
      if (line.rows <= 0) return;
      drawClosedTab(frame, line, titleOf(which, branch));
      log.open(which === "history" ? "hist" : "diff", line, { t: titleLine(titleOf(which, branch)) });
    };

    const openTab = (which: Tab, box: Rect): void => {
      if (which === "diff") {
        if (branch === null || files === null) {
          const title = titleOf("diff", branch);
          const border = titleLine(title);
          const roomy = box.columns >= 3 && box.rows >= 3;
          log.open("diff", box, roomy ? { bd: "s", t: border } : {});
          const inner = roomy ? drawPane(frame, box, { title: border, hint: title.number, focused: tab === "diff" }) : box;
          loading(inner);
          return;
        }
        if (box.rows > 0) drawDiff(frame, box, diffFor(branch, files), theme, now, titleOf("diff", branch), log, tab === "diff");
        return;
      }
      const title = titleOf("history", branch);
      const border = titleLine(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open("hist", box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title: border, hint: title.number, focused: tab === which }) : box;
      if (branch === null) {
        loading(inner);
        return;
      }
      const marks = drawHistory(historyTab, frame, inner, tab === which, now, lay, log);
      if (roomy) drawPaneMarks(frame, box, { title: border, ...marks });
    };

    if (wide) {
      // A settings store that hides the History leaves the Diff alone on the page, and the keys on it.
      if (!historyShown && tab === "history") {
        tab = "diff";
        chord.forget();
        forgetDiff(diffView);
      }
    }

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

    if (!historyShown) {
      openTab("diff", rect);
      return null;
    }
    const width = historyColumns(rect.columns, historyWidth);
    const { first, second } = splitPanes(rect, [Math.max(0, rect.columns - 1 - width), -100]);
    openTab("diff", first);
    openTab("history", second);
    return null;
  }

  /** Whether the Note composer over the Diff holds the page. */
  const composing = (): boolean => tab === "diff" && diffView !== null && diffView.composer !== null;

  /** The page's keys: the Diff's on its tab, the History's on its, the page's two tabs and `a`, and
   * the `g` chords both panes share. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const alone = input.alone;
    const branch = findBranch();
    ensureLoaded(branch);
    // A page the settings opened with the History hidden keeps the keys on the Diff it draws.
    if (isWide(columns) && !historyShown && tab === "history") {
      tab = "diff";
      chord.forget();
      forgetDiff(diffView);
    }

    // The composer stands over the whole pane and takes every key, the page's tab numbers, `a`, `R`
    // and `g` chords included, so nothing typed into a Note's body moves the page under it.
    if (composing() && diffView !== null) {
      return answerDiff(branch !== null && files !== null ? diffFor(branch, files) : diffView, input, frame);
    }

    // A pending Note delete holds the patch: the page's tabs and chords cancel the question through the
    // Diff instead of leaving it behind.
    if (tab === "diff" && diffView !== null && diffView.deleting !== null) {
      return answerDiff(branch !== null && files !== null ? diffFor(branch, files) : diffView, input, frame);
    }

    if (input.name === "mouse") {
      if (isWide(columns) && historyShown && historyMouse(input)) return true;
      if (diffView === null) return false;
      const canDrag = (tab === "diff" || isWide(columns)) && diffView.treeShown;
      return canDrag ? answerDiff(diffView, input, frame) : false;
    }

    /** Shows or hides the side History pane, and remembers the choice; hiding it puts the keys on the Diff. */
    const setHistoryShown = (shown: boolean): void => {
      if (historyShown === shown) return;
      historyShown = shown;
      store.putSetting(LOCAL_HISTORY_SETTING, shown ? "shown" : "hidden");
      if (!shown && tab === "history") {
        tab = "diff";
        chord.forget();
        forgetDiff(diffView);
      }
    };

    const tabTo = (to: Tab): true => {
      if (to === "history" && isWide(columns) && !historyShown) setHistoryShown(true);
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
      } else if (view !== null) focusPatch(view);
      return true;
    };

    const answer = chord.feed(input);
    if (answer === "held") {
      forgetDiff(diffView);
      return true;
    }
    if (answer === "gg") {
      if (tab === "diff" && diffView !== null) return diffTop(diffView);
      historyToTop(historyTab);
      return true;
    }
    if (answer === "second") {
      if (plain && input.text === "h") return tabTo("history");
      if (plain && input.text === "d") return openDiffPane("patch");
      if (plain && input.text === "f") return openDiffPane("files");
      if (plain && input.text === "o") return true;
    }

    if (plain && input.text === "1") return true;
    if (plain && input.text === "2") return tabTo("history");
    if (plain && input.text === "3") return openDiffPane("patch");
    if (plain && input.text === "4") return openDiffPane("files");
    if (plain && alone && input.text === "H" && isWide(columns)) {
      setHistoryShown(!historyShown);
      return true;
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
    if (plain && alone && !deleting && historyWidthKey(input.text)) return true;

    if (input.name === "tab" && isWide(columns)) {
      const from: WidePane = tab === "history" ? "history" : diffView?.focus === "tree" ? "files" : "diff";
      const drawn: WidePane[] = [
        ...(diffView !== null && diffView.treeShown ? (["files"] as const) : []),
        "diff",
        ...(historyShown ? (["history"] as const) : []),
      ];
      const next = nextPane(drawn, from, input.shift);
      if (next === from) return true;
      if (next === "history") return tabTo("history");
      if (tab !== "diff") tabTo("diff");
      if (diffView !== null) {
        if (next === "files") showTree(diffView);
        else focusPatch(diffView);
      }
      return true;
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
    hints: () => (tab === "diff" ? DIFF_HINTS : LOCAL_HISTORY_HINTS),
    encode: () => ({
      stack: {
        s: "local",
        r: repo,
        b: branchName,
        ...(tab === "history" ? { tab: "history" } : {}),
        ...(scopeKey(scope) === ALL_CHANGES_KEY ? {} : { scope: scopeKey(scope) }),
      },
      panes: log.panes(),
    }),
    helpTitle: () => `Keys on the ${tab === "diff" ? "Diff" : "History"}`,
    help: () => (tab === "diff" ? diffHelp(isWide(columns)) : historyHelp(isWide(columns))),
    wantsMouse: () =>
      (isWide(columns) && historyShown) ||
      ((tab === "diff" || isWide(columns)) && diffView !== null && diffView.treeShown),
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      deps.poller.setOpenLocalBranch(null);
    },
  };
}

/** A stored count of columns, or null when the value is none: no number, or not one at all. */
const rememberedColumns = (value: string | null): number | null =>
  typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value) : null;

/** The error message a read or a store throws, as the notice says it. */
const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
