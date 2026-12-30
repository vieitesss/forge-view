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
import { diffOwns } from "./diff-keys.ts";
import { ALL_CHANGES, ALL_CHANGES_KEY, UNCOMMITTED_KEY, UNPUSHED_KEY, scopeKey, scopeWords, type DiffScope } from "./diff-scope.ts";
import {
  DIFF_HINTS,
  createDiffView,
  diffAnswer,
  MOUSE_DIFF_SECTIONS,
  clickPatch,
  clickTree,
  wheelTree,
  jumpFiles,
  diffTop,
  drawDiffPanes,
  forgetDiff,
  keepPlace,
  placeBoxes,
  type DiffView,
} from "./diff-view.ts";
import { boxesOf } from "./diff-notes.ts";
import { paneLog } from "./encode.ts";
import {
  createHistoryTab,
  drawHistory,
  clickHistory,
  historyToTop,
  keyHistory,
  wheelHistory,
  refreshLocalHistory,
  type HistoryTab,
  type LocalHistoryScope,
} from "./history-tab.ts";
import { createFileJump } from "./file-jump.ts";
import { wheelView } from "./follow.ts";
import { markdownLines, type Lay } from "./markdown.ts";
import { noteActions } from "./note-actions.ts";
import { EVERYWHERE, everywhere, type HelpEntry, type HelpSection, type Intent, type PaneIntent, type Screen, type ScreenDeps } from "./screen.ts";
import { createWideColumn, MOUSE_HELP, pageRect, type WidePane } from "./wide-page.ts";

/** What the Local branch page says while the branch's snapshot or its files are being read. */
const LOADING = "loading…";

/** What the History entry says when neither the pull request's head nor `origin/<branch>` is local. */
const UNPUSHED_MISSING = "PR head not fetched — run git fetch";

/** The History's footer on this page: its keys, without the Item page's thread jump. */
const LOCAL_HISTORY_HINTS = "j k move · d u page · gg G ends · space fold · h l fold/unfold · enter diff";

/** Whether the History pane shows in the left column: `shown` or `hidden`. */
export const LOCAL_HISTORY_SETTING = "tui.local.history";

/** The poller methods the Local branch page reads: the shared ones plus the Local snapshot and the
 * open branch's fast loop. */
export interface LocalViewDeps extends Omit<ScreenDeps, "poller"> {
  poller: Pick<Poller, "status" | "refreshRepo" | "watchLocalBranch" | "localStatus" | "subscribeLocalChanges" | "refreshLocal">;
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

  /** The left column's owner: width, visibility, focus and the shared pane keys. */
  const column = createWideColumn({
    store,
    historySetting: LOCAL_HISTORY_SETTING,
    hasFiles: () => findBranch() !== null,
    diffView: () => diffView,
    forgetChord: () => chord.forget(),
  });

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

  /** Asks for a fresh read and keeps what is drawn until it lands: only files changed on disk, so the
   * page has no reason to go blank under the owner. */
  const expire = (): void => {
    filesFor = "";
    historyFor = "";
    loadingFor = null;
    loadId += 1;
  };

  const unwatch = deps.poller.watchLocalBranch({ repo: repoId, branch: branchName });
  const unsubscribe = deps.poller.subscribeLocalChanges((changed) => {
    if (stopped || changed !== repoId) return;
    const branch = findBranch();
    if (branch !== null && stampOfBranch(branch) === branchStamp) expire();
    else invalidate();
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

  /** The Diff's title for a scope: the Local scopes' own words, a commit's, or `Diff` for All
   * changes, as on the Item page. */
  const titleWords = (branch: LocalBranch | null): string => {
    const unpushed = branch?.lastPushedFallback === true ? `vs origin/${branch.branch} (PR head not fetched)` : "Unpushed";
    return scopeWords(scope, "Diff", { unpushed, uncommitted: "Uncommitted" });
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

  /** `;` over Files: the tree it searches is the one the Diff draws, the last one while a read of the
   * branch is under way. */
  const jump = createFileJump({
    column,
    files: () => {
      const branch = findBranch();
      if (branch === null) return null;
      const view = files === null ? diffView : diffFor(branch, files);
      return view === null ? null : jumpFiles(view);
    },
  });

  /** The Diff's view of this scope's files, rebuilt only when the scope, the head, the anchors or the
   * files move, and then with the owner's place in it kept; its own choices are remembered the way the Item page remembers them. */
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
    const last = diffView;
    diffView = createDiffView(scope, shown, {
      settings: store,
      repo: branch.repository,
      commit: scope.kind === "commit" ? scope.commit.oid : branch.head,
      comments: commentsFor(branch, shown, parent),
      head,
      oldAnchor,
      notes: diffNotes,
    });
    if (last !== null && scopeKey(last.scope) === scopeKey(scope)) keepPlace(diffView, last);
    diffStamp = stamp;
    boxesRevision = revision;
    return diffView;
  }

  /** Puts the keys on the right Diff pane without changing the left column. */
  const focusRight = (): true => {
    column.setFocus("diff");
    chord.forget();
    forgetDiff(diffView);
    return true;
  };

  /** Takes a scope from History or `a`, keeping the History's keys where they are. */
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

  const titleOf = (which: WidePane, branch: LocalBranch | null): TabTitle => {
    if (which === "files") return { number: "4", words: "Files" };
    return {
      number: which === "history" ? "2" : "3",
      words:
        which === "history"
          ? `History · ${scopesOf(branch).length + commits.length}`
          : titleWords(branch),
    };
  };

  const pageKeys = (column = false): HelpSection => {
    const entries: HelpEntry[] = [
      ["1 2 3 4", "right pane 1/3, left pane 2/4"],
      ["go gh gd gf", "the same panes"],
      [";", "as gf, then type part of a file's name to jump to it"],
      ["tab / shift+tab", "walk the History, Files and right pane"],
      ["H", "show or hide the History pane (remembered)"],
      ["F", "show or hide the Files pane (remembered)"],
      ["a", "show All changes in the Diff"],
    ];
    entries.splice(6, 0, ...(column ? [["< > =", "resize the left column / reset its share (remembered)"] as HelpEntry] : []), ...MOUSE_HELP);
    return { name: "Local branch page", entries };
  };

  const diffHelp = (column = false): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move in the tree, scroll the diff", "first / last row or line", { back: "q esc", reload: "reload the branch's clone" }) },
    pageKeys(column),
    ...MOUSE_DIFF_SECTIONS,
  ];

  const historyHelp = (column = false): readonly HelpSection[] => [
    { name: EVERYWHERE, entries: everywhere("move between entries", "first / last entry", { back: "q esc", reload: "reload the branch's clone" }) },
    pageKeys(column),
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
    const branch = findBranch();
    ensureLoaded(branch);
    if (branch !== null) {
      historyTab.activeKey = scopeKey(scope);
      refreshLocalHistory(historyTab, { scopes: scopesOf(branch), commits, localCommits });
    }
    const muted = styles.style(theme.muted);
    const rect = pageRect(frame, body);

    const loading = (pane: Rect): void => {
      if (pane.rows <= 0) return;
      text(frame, pane.x, pane.y, LOADING, muted, pane);
      log.line(LOADING);
    };

    /** Draws a pane titled with a pane's title, holding the one word it says while its data is not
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

    const folded = (line: Rect, which: WidePane): void => {
      if (line.rows <= 0) return;
      const title = titleOf(which, branch);
      drawClosedTab(frame, line, title);
      const name = which === "history" ? "hist" : which === "files" ? "tree" : "diff";
      log.open(name, line, { t: paneTitleWords(title) });
    };

    const openHistory = (box: Rect, focused: boolean): void => {
      const title = titleOf("history", branch);
      const border = paneTitleWords(title);
      const roomy = box.columns >= 3 && box.rows >= 3;
      log.open("hist", box, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, box, { title: border, hint: title.number, focused }) : box;
      column.mousePane(box, { to: "history", wheel: (ticks) => wheelHistory(historyTab, ticks), click: (row) => clickHistory(historyTab, row) });
      if (branch === null) {
        loading(inner);
        return;
      }
      const marks = drawHistory(historyTab, frame, inner, focused, now, lay, log);
      if (roomy) drawPaneMarks(frame, box, { title: border, ...marks });
    };

    const openDiffTab = (box: Rect, focused: boolean, treeBox: Rect | null): void => {
      const title = titleOf("diff", branch);
      if (branch === null || files === null) {
        wordPane("diff", box, title, LOADING, column.focus === "diff", title.number);
        column.mousePane(box, { to: "diff" });
        return;
      }
      if (box.rows <= 0) return;
      const view = diffFor(branch, files);
      if (column.focus === "files") view.focus = "tree";
      else if (column.focus === "diff") view.focus = "diff";
      // The composer stands over the Diff pane and takes every key: the panes under it give up the
      // border that says the keys are theirs. A pane too small for the box closes it here, before the
      // footer offers keys that could not be typed in.
      const writing = view.composer === null ? null : composerBox(box);
      if (view.composer !== null && writing === null) view.composer = null;
      if (writing) coverPanes(frame);
      drawDiffPanes(frame, { area: box, tree: treeBox, patch: box, marks: jump.marks() }, view, theme, now, title, log, focused);
      column.mousePane(box, { to: "diff", wheel: (ticks) => wheelView(view.diff, ticks), click: (row) => clickPatch(view, row) });
      if (view.treeShown && treeBox !== null) column.mousePane(treeBox, { to: "files", wheel: (ticks) => wheelTree(view, ticks), click: (row) => clickTree(view, row) });
      if (writing !== null && view.composer !== null) drawComposer(frame, writing, view.composer, "", log);
    };

    column.settleFocus();
    jump.sync();
    const hasFiles = branch !== null;
    column.forgetPanes();
    const layout = column.columnOf(rect);
    const { historyFolded, filesFolded } = layout;
    // The composer covers every pane on the left too, so mark them covered before any is drawn.
    if (branch !== null && files !== null) {
      const view = diffFor(branch, files);
      const writing = view.composer === null ? null : composerBox(layout.right);
      if (view.composer !== null && writing === null) view.composer = null;
      if (writing) coverPanes(frame);
    }
    if (layout.rail !== null) drawRail(frame, layout.rail, hasFiles ? ["H", "F"] : ["H"]);
    if (layout.history !== null) {
      if (historyFolded) folded(layout.history, "history");
      else openHistory(layout.history, column.focus === "history");
    }
    let treeRect: Rect | null = null;
    if (layout.files !== null) {
      if (filesFolded) folded(layout.files, "files");
      else if (files === null) {
        wordPane("tree", layout.files, titleOf("files", branch), LOADING, column.focus === "files", "4");
        column.mousePane(layout.files, { to: "files" });
      }
      else treeRect = layout.files;
    }
    openDiffTab(layout.right, column.focus === "diff" || column.focus === "files", treeRect);
    return null;
  }

  /** Whether the Note composer over the Diff holds the page. */
  const composing = (): boolean => diffView !== null && diffView.composer !== null;

  /** The page's keys: the focused pane's keys, the page's panes and `a`, and the `g` chords both
   * panes share. */
  function key(input: Key, frame: Frame): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    const alone = input.alone;
    const branch = findBranch();
    ensureLoaded(branch);
    column.settleFocus();

    // An open File jump takes the page's keys; the one it hands back is answered as any other.
    if (jump.isOpen()) {
      const answer = jump.key(input);
      if (answer !== "page") return answer === "taken";
    }

    // The composer stands over the whole pane and takes every key, the page's numbers, `a`, `R`
    // and `g` chords included, so nothing typed into a Note's body moves the page under it.
    if (composing() && diffView !== null) {
      return answerDiff(branch !== null && files !== null ? diffFor(branch, files) : diffView, input, frame);
    }

    // A pending Note delete holds the patch: the page's keys and chords cancel the question through
    // the Diff instead of leaving it behind.
    if (diffView !== null && diffView.deleting !== null) {
      // No mouse report answers or cancels the question.
      if (input.name === "mouse") return false;
      return answerDiff(branch !== null && files !== null ? diffFor(branch, files) : diffView, input, frame);
    }

    if (input.name === "mouse") {
      const answer = column.mouseKey(input, frame);
      return typeof answer === "boolean" ? answer : key(answer, frame);
    }

    const answer = chord.feed(input);
    if (answer === "held") {
      forgetDiff(diffView);
      return true;
    }
    if (answer === "gg") {
      if (column.focus === "history") {
        historyToTop(historyTab);
        return true;
      }
      if (branch !== null && files !== null) return diffTop(diffFor(branch, files));
      return true;
    }
    if (answer === "second") {
      if (plain && input.text === "h") return column.focusLeft("history");
      if (plain && input.text === "d") return focusRight();
      if (plain && input.text === "f") return column.focusLeft("files");
      if (plain && input.text === "o") return focusRight();
    }

    if (plain && input.text === "1") return focusRight();
    if (plain && input.text === "2") return column.focusLeft("history");
    if (plain && input.text === "3") return focusRight();
    if (plain && input.text === "4") return column.focusLeft("files");
    if (plain && alone && input.text === ";") return jump.start();
    if (column.paneKey(input, frame)) return true;
    if (plain && alone && input.text === "R") {
      invalidate();
      void deps.poller.refreshLocal();
      deps.redraw();
      forgetDiff(diffView);
      return true;
    }

    if (plain && alone && input.text === "a") {
      if (diffView !== null) diffView.selection = null;
      chord.forget();
      forgetDiff(diffView);
      return chooseScope(ALL_CHANGES);
    }
    if (column.focus === "history") {
      const answered = keyHistory(historyTab, input, null);
      if (answered !== false) return paneAnswer(answered, frame);
    } else if (column.focus === "files") {
      if (branch !== null && files !== null) {
        const view = diffFor(branch, files);
        view.focus = "tree";
        const answered = answerDiff(view, input, frame);
        // `enter`/`l` on a file moves the Diff's focus to its patch: the right pane shows the Diff
        // at that file and the keys are there; moving in the tree never leaves Files.
        if (column.focus === "files" && (view.focus as string) === "diff") {
          column.setFocus("diff");
          chord.forget();
        }
        if (answered !== false) return answered;
      }
      if (diffOwns(input)) return true;
    } else if (column.focus === "diff") {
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

  return {
    breadcrumb: () => [repo, branchName],
    draw,
    key,
    forgetMouse: () => column.forgetMouse(),
    footer: (columns) => jump.footer(columns),
    hints: () =>
      column.focus === "history" ? LOCAL_HISTORY_HINTS : DIFF_HINTS,
    encode: () => {
      const focused = column.focus === "history" || column.focus === "files" ? column.focus : null;
      return {
        stack: {
          s: "local",
          r: repo,
          b: branchName,
          ...(focused === null ? {} : { f: focused }),
          ...(scopeKey(scope) === ALL_CHANGES_KEY ? {} : { scope: scopeKey(scope) }),
        },
        panes: log.panes(),
      };
    },
    helpTitle: () => `Keys on the ${column.focus === "history" ? "History" : column.focus === "files" ? "Files" : "Diff"}`,
    help: () => {
      const columnKeys = column.columnShown();
      return column.focus === "history" ? historyHelp(columnKeys) : diffHelp(columnKeys);
    },
    wantsMouse: () => !jump.isOpen() && !composing(),
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      unwatch();
    },
  };
}

/** The error message a read or a store throws, as the notice says it. */
const wordsOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
