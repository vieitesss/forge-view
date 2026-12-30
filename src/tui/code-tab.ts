// The Repository view's Code tab: the README of the default branch, drawn as Markdown in one pane.
// What the cache holds is drawn at once; the head and then its README are read from GitHub in the
// background, off the first frame's turn, and once per entry. A new head's README replaces the old
// only when it lands. The scrolling body is the Item page's Overview's, shared in scroll-body.ts.

import { text, wrap, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import { defaultBranchHead, readme as readReadme } from "../default-branch.ts";
import { RateLimited, type DefaultBranchHead, type GhTransport, type Readme } from "../github/index.ts";
import type { DefaultBranchCheck } from "../poller/index.ts";
import type { Store } from "../store/index.ts";
import { drawClosedTab, drawPane, drawPaneMarks, drawRail, drawWord, paneTitleWords, type Notice, type PaneTitle } from "./chrome.ts";
import { gChord } from "./chord.ts";
import { createCodeCommit } from "./code-commit.ts";
import { createCodeFile } from "./code-file.ts";
import { createCodeFiles, FILES_TITLE } from "./code-files.ts";
import { createCodeHistory, HISTORY_TITLE } from "./code-history.ts";
import { drawCommitRow, layoutCommitSection, toggleCommitSection } from "./commit-info.ts";
import { diffOwns } from "./diff-keys.ts";
import { clickPatch, clickTree, DIFF_SECTIONS, diffAnswer, diffTop, drawDiffPanes, encodeSegments, forgetDiff, jumpFiles, toggleCommitMessage, type DiffView } from "./diff-view.ts";
import type { PaneSink } from "./encode.ts";
import { createFileJump } from "./file-jump.ts";
import { ITEM_HISTORY_SETTING } from "./item-view.ts";
import { markdownLines } from "./markdown.ts";
import { palette } from "./palette.ts";
import { drawMarkdownBody, keyScrollBody, wheelScrollBody, type ScrollBody } from "./scroll-body.ts";
import { EVERYWHERE, type HelpEntry, type HelpSection, type Intent, type ItemOpener, type RefreshPoller } from "./screen.ts";
import { createWideColumn, MOUSE_HELP, pageRect } from "./wide-page.ts";
import { wheelView } from "./follow.ts";
import { keepWrap, wrapOf } from "./wrap.ts";

/** What the Code tab reads and writes: the store it caches in, the poller that fills the repository
 * listing and takes rate limits, and the transport and clock every GitHub read runs through. */
export interface CodeDeps {
  store: Store;
  repo: string;
  poller: RefreshPoller;
  clock: Clock;
  open: (url: string) => void;
  /** Opens an Item's page over this view, for the open commit's pull request on `L`. */
  item: ItemOpener;
  redraw: () => void;
  emitNotice?: (notice: Notice) => void;
  githubTransport?: GhTransport;
}

export interface CodeTab {
  draw(frame: Frame, box: Rect, log: PaneSink): void;
  key(input: Key, frame: Frame, showTab: (tab: "prs" | "issues") => boolean): boolean | Intent;
  /** Reads the default branch head and then its README, unless already reading or backed off. */
  refresh(): Promise<void>;
  /** Applies the scheduled default branch head check: reads only when the head moved or nothing is shown. */
  checked(check: DefaultBranchCheck): void;
  /** The commit whose drawn README or open file is on screen, or null while none is. */
  shownHead(): DefaultBranchHead | null;
  /** The open file's path and commit, or null while the README is shown. */
  shownFile(): { path: string; commit: string } | null;
  /** The open commit's full sha, or null while no commit is open. */
  shownCommit(): string | null;
  /** What the footer says on the Code tab: the focused pane's keys, the left column's own keys
   * where they work, then the app's common tail. */
  hints(): string;
  /** Entries of `hints()` that must survive narrow widths whole. */
  pinnedHints(): readonly string[];
  /** The whole footer while the File jump is open, else null. */
  footer(columns: number): string | null;
  /** Every key the Code tab answers, for `?`, in the sections the keymap names. */
  help(): readonly HelpSection[];
  /** Ends a divider drag and forgets the first click a second one would follow: on a key, and when
   * the Code tab stops drawing the divider. */
  forgetMouse(): void;
  /** Whether the Code tab wants the terminal's mouse reports: only while the divider shows. */
  wantsMouse(): boolean;
}

/** The one-line states, and the README that replaces them once a commit's README is on screen. */
type CodeView =
  | { kind: "loading" | "no-commits" | "untracked" }
  | { kind: "no-readme"; head: DefaultBranchHead }
  | { kind: "readme"; head: DefaultBranchHead; readme: Readme };

const LOADING = "loading…";
const NO_README = "This commit has no README.";
const NO_COMMITS = "This repository has no commits.";
const TOO_LARGE = "README is too large to show — press o to open it on GitHub.";

export function createCodeTab(deps: CodeDeps): CodeTab {
  const lines = markdownLines();
  const fileLines = markdownLines();
  const scroll: ScrollBody = {
    top: 0,
    max: 0,
    page: 1,
    wrap: wrapOf(deps.store),
    left: 0,
    leftmost: 0,
  };
  const chord = gChord();
  const files = createCodeFiles({
    store: deps.store,
    repo: deps.repo,
    poller: deps.poller,
    clock: deps.clock,
    redraw: deps.redraw,
    githubTransport: deps.githubTransport,
  });
  const file = createCodeFile({
    store: deps.store,
    repo: deps.repo,
    poller: deps.poller,
    clock: deps.clock,
    redraw: deps.redraw,
    githubTransport: deps.githubTransport,
    markdown: fileLines,
  });
  const history = createCodeHistory(deps);
  const emitNotice = deps.emitNotice ?? ((): void => {});
  const commit = createCodeCommit({
    store: deps.store,
    repo: deps.repo,
    poller: deps.poller,
    clock: deps.clock,
    redraw: deps.redraw,
    emitNotice,
    githubTransport: deps.githubTransport,
  });
  const column = createWideColumn({
    store: deps.store,
    historySetting: ITEM_HISTORY_SETTING,
    hasFiles: () => true,
    diffView: () => commit.view(),
    forgetChord: () => chord.forget(),
  });
  /** `;` over Files: the tree it searches is the one drawn, the open commit's or the head's. */
  const jump = createFileJump({
    column,
    files: () => {
      if (!commit.isOpen()) return files.jumpFiles();
      const view = commit.view();
      return view === null ? null : jumpFiles(view);
    },
  });
  let view: CodeView = { kind: "loading" };
  let error: string | null = null;
  let cacheRead = false;
  let requested = false;
  let refreshScheduled = false;
  let readmeSettled = false;
  let reading = false;
  /** A read that failed retries on the next head check, even when the head has not moved. */
  let retryRead = false;

  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);
  const rememberWrap = (wrap: boolean): void => keepWrap(deps.store, wrap);

  function resetUntracked(): void {
    view = { kind: "untracked" };
    error = null;
    retryRead = false;
    readmeSettled = false;
    files.clear();
    history.clear();
    file.close();
    commit.close();
  }

  /** Reads the cache once, on the first draw: the head's README if it was kept, else whatever the
   * cache says about the head, else loading. */
  function readCache(): void {
    cacheRead = true;
    if (!isTracked()) {
      view = { kind: "untracked" };
      return;
    }
    const head = deps.store.getDefaultBranchHead(deps.repo);
    if (head === null) {
      view = { kind: "loading" };
      return;
    }
    if (head.value === null) {
      view = { kind: "no-commits" };
      return;
    }
    const cached = deps.store.getReadme(deps.repo, head.value.sha);
    if (cached === null) {
      view = { kind: "loading" };
      return;
    }
    if (cached.value === null) {
      view = { kind: "no-readme", head: head.value };
      readmeSettled = true;
      return;
    }
    view = { kind: "readme", head: head.value, readme: cached.value };
    readmeSettled = true;
  }

  /** Keeps the body's wrapping in step with the store's shared setting, as the Preview does. */
  function syncWrap(): void {
    const wrap = wrapOf(deps.store);
    if (wrap === scroll.wrap) return;
    scroll.wrap = wrap;
    scroll.left = 0;
  }

  /** The README on screen, as its path for the pane's title: the pane has no README yet to name. */
  function titleOf(): string {
    return file.path() ?? (view.kind === "readme" ? view.readme.path : "Code");
  }

  /** The GitHub page of the focused commit, open file, or README when no file is open. */
  function urlOf(): string | null {
    if (historyFocused()) return history.url();
    if (file.isOpen()) {
      const commit = file.commit();
      const path = file.path();
      if (commit !== null && path !== null) {
        const at = encodeSegments(commit);
        if (file.isSubmodule()) return `https://github.com/${deps.repo}/tree/${at}`;
        return `https://github.com/${deps.repo}/blob/${at}/${encodeSegments(path)}`;
      }
    }
    if (commit.isOpen()) return commit.commit()?.url ?? null;
    return view.kind === "readme" ? view.readme.htmlUrl : null;
  }

  /** Keeps the Files pane's tree in step with the commit on screen. */
  function syncFiles(): void {
    const head = viewHead();
    files.sync(head?.sha ?? null, readmeSettled && !(refreshScheduled || reading));
  }

  /** Keeps the History pane's cached first page in step with the commit on screen and reads the
   * first page once the README has settled and its tree is on hand or has failed. */
  function syncHistory(): void {
    const head = viewHead();
    const ready = head !== null && readmeSettled && !(refreshScheduled || reading) && files.settled(head.sha);
    history.sync(head?.sha ?? null, ready);
  }

  /** Follows an open file's path into the commit the README now shows, once its tree is loaded. */
  function syncFile(): void {
    const head = viewHead();
    if (!file.isOpen() || head === null || file.commit() === head.sha || files.loadedSha() !== head.sha) return;
    const path = file.path();
    if (path === null) return;
    const entry = files.entry(path);
    if (entry === null) file.missing(path, head.sha, files.loadedTruncated());
    else file.follow(entry, head.sha);
  }

  /** What the Files pane says when the repository has no commit's tree to show. */
  function filesWord(): string | null {
    if (view.kind === "untracked") return "not tracked";
    return view.kind === "no-commits" ? NO_COMMITS : null;
  }

  /** Puts the keys and the next `g` on the README. */
  const focusReadme = (): void => {
    const view = commit.view();
    if (view !== null) forgetDiff(view);
    column.setFocus("diff");
    chord.forget();
  };

  /** Closes the open file or commit, and returns to the README with its own scroll. */
  const showReadme = (): true => {
    file.close();
    commit.close();
    focusReadme();
    return true;
  };

  /** The pane with the keys is the Files tree, drawn beside the README. */
  function filesFocused(): boolean {
    return column.focus === "files" && column.filesShown();
  }

  /** The pane with the keys is the History list, drawn above the Files tree. */
  function historyFocused(): boolean {
    return column.focus === "history" && column.historyShown();
  }

  /** The word a commit pane says while its Diff has no files yet. */
  function commitWord(): string {
    const failed = commit.error();
    return failed === null ? LOADING : `could not load commit: ${failed}`;
  }

  /** Draws the page: the History and Files panes beside the README in the left column. */
  function draw(frame: Frame, box: Rect, log: PaneSink): void {
    if (!cacheRead) readCache();
    // An untracked repository is drawn as untracked at once, even if it left the Allowlist after
    // this view opened, and no read is started for it.
    if (!isTracked()) resetUntracked();
    if (!requested) {
      requested = true;
      // Entering the view draws the cached content first; the read starts after this frame's turn,
      // as the poller's own missing-repository fetch does.
      if (isTracked()) {
        refreshScheduled = true;
        setImmediate(() => {
          refreshScheduled = false;
          void refresh();
        });
      }
    }
    // A drag the Code tab left mid-air and hiding Files ends it with the divider.
    if (!column.columnShown()) column.forgetMouse();
    syncWrap();
    syncFiles();
    syncFile();
    syncHistory();
    const before = column.focus;
    column.settleFocus();
    if (column.focus !== before) chord.forget();
    jump.sync();
    column.forgetPanes();
    const layout = column.columnOf(pageRect(frame, box));
    const openCommit = commit.isOpen() ? commit.commit() : null;
    const commitView = openCommit === null ? null : commit.view();
    const wordPane = (name: string, rect: Rect, title: PaneTitle, word: string, focused: boolean, bad: boolean): void => {
      const border = paneTitleWords(title);
      const roomy = rect.columns >= 3 && rect.rows >= 3;
      log.open(name, rect, roomy ? { bd: "s", t: border } : {});
      const inner = roomy ? drawPane(frame, rect, { title, focused }) : rect;
      if (inner.rows > 0 && inner.columns > 0) drawWord(frame, inner, word, log, bad ? "bad" : undefined);
    };
    if (layout.rail !== null) drawRail(frame, layout.rail, ["H", "F"]);
    if (layout.history !== null) {
      if (layout.historyFolded) {
        drawClosedTab(frame, layout.history, HISTORY_TITLE);
        log.open("hist", layout.history, { t: paneTitleWords(HISTORY_TITLE) });
      } else {
        history.draw(frame, layout.history, log, filesWord(), column.focus === "history", openCommit?.oid ?? null);
        column.mousePane(layout.history, { to: "history", wheel: history.wheel, click: history.click });
      }
    }
    if (layout.files !== null) {
      if (layout.filesFolded) {
        drawClosedTab(frame, layout.files, FILES_TITLE);
        log.open("tree", layout.files, { t: paneTitleWords(FILES_TITLE) });
      } else if (openCommit === null) {
        files.draw(frame, layout.files, log, filesWord(), column.focus === "files", jump.marks());
        column.mousePane(layout.files, { to: "files", wheel: files.wheel, click: files.click });
      } else if (commitView === null) {
        wordPane("tree", layout.files, FILES_TITLE, commitWord(), column.focus === "files", commit.error() !== null);
        column.mousePane(layout.files, { to: "files" });
      }
    }
    const readmeBox = layout.right;
    if (openCommit !== null) {
      const diffBox = readmeBox;
      const title = commit.title()!;
      if (commitView === null) {
        column.mousePane(diffBox, { to: "diff" });
        const border = paneTitleWords(title);
        const roomy = diffBox.columns >= 3 && diffBox.rows >= 3;
        log.open("patch", diffBox, roomy ? { bd: "s", t: border } : {});
        const inner = roomy ? drawPane(frame, diffBox, { title, focused: column.focus === "diff" }) : diffBox;
        const section = commit.section();
        if (inner.rows > 0 && inner.columns > 0 && section !== null) {
          layoutCommitSection(section, inner.columns, inner.rows, null);
          let y = inner.y;
          const bottom = inner.y + inner.rows;
          const rowsBottom = section.rows.length >= inner.rows ? bottom - 1 : bottom;
          for (const row of section.rows) {
            if (y >= rowsBottom) break;
            drawCommitRow(frame, inner, y, row, deps.clock(), (muted) => frame.styles.style(muted ? frame.theme.muted : {}), log);
            y++;
          }
          if (y < bottom) {
            drawWord(frame, { x: inner.x, y, columns: inner.columns, rows: bottom - y }, commitWord(), log, commit.error() === null ? undefined : "bad");
          }
        }
        return;
      }
      if (column.focus === "files") commitView.focus = "tree";
      else if (column.focus === "diff") commitView.focus = "diff";
      const treeBox = layout.files !== null && !layout.filesFolded && column.filesShown() ? layout.files : null;
      drawDiffPanes(
        frame,
        { area: diffBox, tree: treeBox, patch: diffBox, marks: jump.marks() },
        commitView,
        frame.theme,
        deps.clock(),
        title,
        log,
        column.focus !== "history",
        FILES_TITLE,
      );
      column.mousePane(diffBox, { to: "diff", wheel: (ticks) => wheelView(commitView.diff, ticks), click: (row) => clickPatch(commitView, row) });
      if (commitView.treeShown && treeBox !== null) column.mousePane(treeBox, { to: "files", wheel: (ticks) => wheelView(commitView.tree, ticks), click: (row) => clickTree(commitView, row) });
      return;
    }
    const title = titleOf();
    log.open("code", readmeBox, { bd: "s", t: title });
    const inner = drawPane(frame, readmeBox, { title, focused: column.focus === "diff" });
    const failure =
      error === null || inner.rows <= 0
        ? []
        : wrap(`could not refresh the default branch: ${error}`, inner.columns).slice(0, inner.rows);
    const body: Rect = { ...inner, rows: Math.max(0, inner.rows - failure.length) };

    let wheel: ((ticks: number) => void) | undefined;
    if (file.isOpen()) {
      wheel = file.wheel;
      const marks = file.draw(frame, body, log);
      drawPaneMarks(frame, readmeBox, { title, ...marks });
    } else if (view.kind === "readme" && view.readme.text !== null) {
      wheel = (ticks) => wheelScrollBody(scroll, ticks);
      drawMarkdownBody(scroll, frame, body, view.readme.text, lines, log);
      drawPaneMarks(frame, readmeBox, { title, above: scroll.top, below: scroll.max - scroll.top });
    } else {
      const message =
        view.kind === "readme"
          ? TOO_LARGE
          : view.kind === "no-readme"
            ? NO_README
            : view.kind === "no-commits"
              ? NO_COMMITS
              : view.kind === "untracked"
                ? "not tracked"
                : LOADING;
      drawWord(frame, body, message, log);
    }
    column.mousePane(readmeBox, { to: "diff", wheel });
    if (failure.length > 0) {
      const bad = frame.styles.style({ fg: palette().tone.bad });
      for (const [offset, line] of failure.entries()) {
        text(frame, inner.x, inner.y + inner.rows - failure.length + offset, line, bad, inner);
        log.line(line);
      }
    }
  }

  /** Applies a key through the open commit's Diff, turning its link answers into the page's. */
  function answerDiff(view: DiffView, input: Key, frame: Frame): boolean | Intent {
    return diffAnswer(view, input, frame, {
      clock: deps.clock,
      notice: emitNotice,
      answer: (answer, at): boolean | Intent => {
        if (typeof answer === "boolean") return answer;
        if (answer.kind === "open") {
          deps.open(answer.url);
          return true;
        }
        if (answer.kind === "copied") {
          at.copy(answer.url);
          return { kind: "copied", url: answer.url };
        }
        return true;
      },
    });
  }

  function key(input: Key, frame: Frame, showTab: (tab: "prs" | "issues") => boolean): boolean | Intent {
    const plain = !input.ctrl && !input.alt;
    column.settleFocus();
    // An open File jump takes the tab's keys; the one it hands back is answered as any other.
    if (jump.isOpen()) {
      const answer = jump.key(input);
      if (answer !== "page") return answer === "taken";
    }
    if (input.name === "mouse") {
      // A second click on a row is the key that row takes.
      const answer = column.mouseKey(input, frame);
      return typeof answer === "boolean" ? answer : key(answer, frame, showTab);
    }
    // `esc` closes an open file or commit from either pane; with neither open it reaches the app's way back.
    if (input.name === "escape" && (file.isOpen() || commit.isOpen())) return showReadme();
    const answer = chord.feed(input);
    if (answer === "held") {
      const view = commit.view();
      if (view !== null) forgetDiff(view);
      return true;
    }
    if (answer === "gg") {
      if (historyFocused()) return history.top();
      if (commit.isOpen()) {
        const view = commit.view();
        if (view !== null) return diffTop(view);
        return true;
      }
      if (filesFocused()) return files.top();
      if (file.isOpen()) return file.top();
      scroll.top = 0;
      return true;
    }
    if (answer === "second" && plain) {
      if (input.text === "h") return column.focusLeft("history");
      if (input.text === "r" && (file.isOpen() || commit.isOpen())) return showReadme();
      if (input.text === "p") return showTab("prs");
      if (input.text === "i") return showTab("issues");
      if (input.text === "o" || input.text === "d") {
        focusReadme();
        return true;
      }
      if (input.text === "f") return column.focusLeft("files");
    }
    if (plain && input.text === "1") {
      focusReadme();
      return true;
    }
    // The column answers F, tab and the width keys wherever the keys sit.
    if (column.paneKey(input, frame)) return true;
    if (plain && input.alone && input.text === ";") return jump.start();
    if (plain && input.alone && input.text === "m" && commit.isOpen()) {
      const view = commit.view();
      if (view !== null) return toggleCommitMessage(view);
      const section = commit.section();
      return section === null ? false : toggleCommitSection(section);
    }
    if (plain && input.alone && input.text === "L" && commit.isOpen()) {
      const pullRequest = commit.commit()?.pullRequest ?? null;
      return pullRequest === null ? false : { kind: "push", screen: deps.item(deps.repo, pullRequest.number) };
    }
    if (historyFocused()) {
      if (plain && input.name === "enter") {
        const chosen = history.commit();
        if (chosen !== null) {
          file.close();
          commit.open(chosen);
          chord.forget();
        }
        return true;
      }
      if (history.key(input)) return true;
    } else if (commit.isOpen()) {
      const view = commit.view();
      if (filesFocused()) {
        if (view !== null) {
          view.focus = "tree";
          const answered = answerDiff(view, input, frame);
          const focusAfter: string = view.focus;
          if (filesFocused() && focusAfter === "diff") {
            column.setFocus("diff");
            chord.forget();
          }
          if (answered !== false) return answered;
        }
      } else if (view !== null) {
        view.focus = "diff";
        const answered = answerDiff(view, input, frame);
        if (answered !== false) return answered;
      }
      if (plain && input.alone && input.text === "x") return false;
      // `o`/`y` fall through to the commit's page when the Diff has no link to give.
      const link = plain && input.alone && (input.text === "o" || input.text === "y");
      if (diffOwns(input) && !link) return true;
    } else if (filesFocused()) {
      if (
        files.key(input, (entry, path) => {
          const head = viewHead();
          if (head === null) return;
          file.open(entry, path, head.sha);
          focusReadme();
        })
      ) {
        return true;
      }
    } else if (file.isOpen()) {
      if (file.key(input)) return true;
    } else if (keyScrollBody(scroll, input, rememberWrap)) {
      return true;
    }
    if (plain && input.alone) {
      const url = urlOf();
      if (input.text === "o" && url !== null) {
        deps.open(url);
        return true;
      }
      if (input.text === "y" && url !== null) {
        frame.copy(url);
        return { kind: "copied", url };
      }
    }
    if (plain && input.alone && input.text === "R") {
      file.reread();
      commit.retry();
    }
    return false;
  }

  const viewHead = (): DefaultBranchHead | null =>
    view.kind === "readme" || view.kind === "no-readme" ? view.head : null;

  /** The commit on the corner: the drawn file's, else the branch's. The open commit's sha is its pane's title. */
  const shownHead = (): DefaultBranchHead | null => {
    const head = viewHead();
    if (head === null) return null;
    const commitOid = file.isOpen() ? file.commit() : null;
    return commitOid === null || commitOid === head.sha ? head : { ...head, sha: commitOid };
  };

  const shownFile = (): { path: string; commit: string } | null => {
    const path = file.path();
    const commit = file.commit();
    return path === null || commit === null ? null : { path, commit };
  };

  const shownCommit = (): string | null => commit.commit()?.oid ?? null;

  function needsHeadRefresh(check: Exclude<DefaultBranchCheck, { status: "failed" }>): boolean {
    if (check.status === "unchanged") return false;
    if (check.status === "empty") return view.kind !== "no-commits";
    const drawn = viewHead();
    return drawn === null || drawn.sha !== check.sha;
  }

  function checked(check: DefaultBranchCheck): void {
    if (!isTracked()) {
      resetUntracked();
      deps.redraw();
      return;
    }
    if (check.status === "failed") {
      error = check.error;
      deps.redraw();
      return;
    }
    if (retryRead || view.kind === "loading" || view.kind === "untracked" || needsHeadRefresh(check)) {
      void refresh();
      return;
    }
    if (error !== null) {
      error = null;
      deps.redraw();
    }
    const head = viewHead();
    if (head !== null) {
      files.retry(head.sha);
      history.retry(head.sha);
      if (readmeSettled && !reading && files.settled(head.sha)) history.sync(head.sha, true);
    }
    file.retry();
    commit.retry();
  }

  async function refresh(): Promise<void> {
    if (reading) return;
    if (!isTracked()) {
      resetUntracked();
      deps.redraw();
      return;
    }
    // No read starts while the poller is backed off: a rate limit already asked for quiet.
    if (deps.poller.status().backedOffUntil !== null) return;
    reading = true;
    try {
      const head = await defaultBranchHead(deps.store, deps.repo, deps.githubTransport, deps.clock);
      if (!isTracked()) {
        resetUntracked();
        return;
      }
      if (head === null) {
        deps.store.putDefaultBranchHead(deps.repo, null);
        view = { kind: "no-commits" };
        error = null;
        retryRead = false;
        readmeSettled = false;
        files.clear();
        history.clear();
        file.close();
        commit.close();
        return;
      }
      const next = await readReadme(deps.store, deps.repo, head.sha, deps.githubTransport, deps.clock);
      if (!isTracked()) {
        resetUntracked();
        return;
      }
      // The head row follows its README: a failed or interrupted README read leaves the last
      // README's commit cached, so the next entry can draw that README at once.
      deps.store.putDefaultBranchHead(deps.repo, head);
      view = next === null ? { kind: "no-readme", head } : { kind: "readme", head, readme: next };
      error = null;
      retryRead = false;
      readmeSettled = true;
      void files.readAfterReadme(head.sha).then(() => {
        const shown = viewHead();
        if (shown !== null && shown.sha === head.sha && isTracked()) history.readAfterTree(head.sha);
      });
    } catch (failure) {
      if (failure instanceof RateLimited) deps.poller.backOff(failure);
      error = failure instanceof Error ? failure.message : String(failure);
      retryRead = true;
    } finally {
      reading = false;
      deps.redraw();
    }
  }

  /** What the footer says the commit Diff answers: the Diff's read-only keys, without the Note
   * and box keys the commit view has no data for. */
  const COMMIT_HINTS = "j k scroll · space fold · ] [ file · } { hunk · s split · w wrap · h l scroll · F files";

  /** The commit's own keys while one is open: `m` when its message is cut, and `L` when it names a
   * pull request. They work from all three panes, so every footer for an open commit carries them. */
  function commitHints(): string[] {
    const open = commit.commit();
    const section = commit.section();
    if (open === null || section === null) return [];
    const keys: string[] = [];
    if (section.tall) keys.push(section.expanded ? "m cut" : "m all");
    if (open.pullRequest !== null) keys.push(`L #${open.pullRequest.number}`);
    return keys;
  }

  /** The commit Diff's help tables: the Diff's sections that act on a commit's files, without the
   * PR and Note keys Code does not answer and with its own `space` and `o`/`y` wording. */
  const COMMIT_SECTIONS: readonly HelpSection[] = DIFF_SECTIONS
    .filter((section) => section.name !== "Diff, on a box")
    .map((section) => ({
      ...section,
      entries: section.entries.flatMap(([key, meaning]): HelpEntry[] => {
        if (key === "a" || key === "n / N" || key === "V" || key === "c") return [];
        if (key === "space") return [[key, "fold/unfold a folder or a file in the tree, or the file under the patch's cursor"]];
        if (key === "o / y") return [[key, "open / copy the Diff's file, or the commit when there is none, on GitHub"]];
        return [[key, meaning]];
      }),
    }));

  /** What the footer says on the Code tab: the focused pane's most useful keys, then the app's
   * common tail. `o y link` and `R reload` are the tail's, as on every screen. */
  function hints(): string {
    const commitOpen = commit.isOpen();
    const open = file.isOpen() || commitOpen ? ["gr readme"] : [];
    if (historyFocused()) {
      return [
        ...open,
        ...(commitOpen ? commitHints() : []),
        "enter diff",
        "j/k move",
        "d/u page",
        "gg/G ends",
        "tab",
        "H history",
        "gh history",
        "F files",
        "gf files",
        "go/gd",
        "< > =",
      ].join(" · ");
    }
    if (commitOpen) return [...open, ...commitHints(), COMMIT_HINTS].join(" · ");
    if (filesFocused()) {
      return [...open, "j/k move", "space fold", "l unfold", "h climb", "tab", "H history", "F files", "gf files", "go/gd", "< > =", "x untrack"].join(" · ");
    }
    const keys = [...open, "j/k scroll", "d/u page", "gg/G ends", "w wrap"];
    if (column.columnShown()) keys.push("tab");
    keys.push("H history", "F files", "gf files", "go/gd");
    if (column.columnShown()) keys.push("< > =", "1/2/3 gp/gi");
    else keys.push("1/2/3 gp/gi", "x untrack");
    return keys.join(" · ");
  }

  /** The hints that survive every width while a file or commit is open. */
  function pinnedHints(): readonly string[] {
    if (file.isOpen()) return ["gr readme"];
    return commit.isOpen() ? ["gr readme", ...commitHints()] : [];
  }

  /** This tab's keys, grouped as the keymap groups them: the ones every screen answers, then the
   * Repository view's own, as the Code tab takes them. */
  function help(): readonly HelpSection[] {
    const focused = filesFocused();
    const inHistory = historyFocused();
    const commitOpen = commit.isOpen();
    const commitSection = commit.section();
    const pullRequest = commit.commit()?.pullRequest ?? null;
    const onList = focused || inHistory;
    const open = file.isOpen();
    const pane = open ? "file" : commitOpen ? "commit Diff" : "README";
    const panePossessive = `${pane}'s`;
    return [
      {
        name: EVERYWHERE,
        entries: [
          [
            "j k, ↑ ↓",
            focused ? "move in the tree" : inHistory ? "move in the History list" : `scroll the ${pane}`,
          ],
          ["d u, ctrl-d ctrl-u", "half a page"],
          [
            "gg / G",
            focused ? "first / last row" : inHistory ? "first / last commit" : "first line / last line",
          ],
          ["/", "open Search"],
          [
            "R",
            open
              ? "reload the branch and repository, retry the file"
              : commitOpen
                ? "reload the branch and repository, retry the commit"
                : "reload the default branch and this repository",
          ],
          ["?", "this help (? or esc closes it)"],
          ["q h esc", "back"],
          ["ctrl-c", "quit"],
        ],
      },
      {
        name: "Repository view",
        entries: [
          ["1 2 3, gp gi", "Code / PRs / Issues"],
          ...(onList || commitOpen
            ? []
            : ([
                ["w", `wrap the ${panePossessive} code, or cut it`],
                ["← →", `step the ${panePossessive} code sideways`],
              ] as HelpEntry[])),
          ["x", "untrack this repository"],
          [
            "o",
            inHistory
              ? "open the selected commit on GitHub"
              : commitOpen && !open
                ? "open the Diff's file, or the commit when there is none, on GitHub"
                : `open the ${pane} on GitHub`,
          ],
          [
            "y",
            inHistory
              ? "copy the selected commit's link"
              : commitOpen && !open
                ? "copy the link to the Diff's file, or the commit when there is none"
                : `copy the ${panePossessive} link`,
          ],
        ] as HelpEntry[],
      },
      {
        name: "Code",
        entries: [
          ...(open || commitOpen
            ? ([
                [
                  "gr",
                  open ? "close the file and show the README" : "close the commit and show the README",
                ],
                ["esc", open ? "close the open file, from either pane" : "close the open commit, from either pane"],
              ] as HelpEntry[])
            : []),
          [
            "enter l",
            commitOpen
              ? "in the commit's Files, jump to the file's patch, focusing the Diff"
              : "in Files, open a file, or focus the open one",
          ],
          ...(commitOpen && commitSection?.tall
            ? ([ ["m", commitSection.expanded ? "cut the commit message to a third of the pane" : "show the whole commit message"] ] as HelpEntry[])
            : []),
          ...(commitOpen && pullRequest !== null
            ? ([ ["L", `open pull request #${pullRequest.number}`] ] as HelpEntry[])
            : []),
          ...(column.columnShown()
            ? [["tab / shift+tab", `switch between History, Files and the ${pane}`]] as HelpEntry[]
            : []),
          ["H", "show or hide the History pane (remembered)"],
          ["gh", "focus the History list, showing it when hidden"],
          ["F", "show or hide the Files pane (remembered)"],
          ["gf", "focus the Files tree, showing it when hidden"],
          [";", "as gf, then type a file name's start to jump to it"],
          ["go / gd", `focus the ${pane}`],
          ...(column.columnShown() ? [["< > =", "narrow, widen or reset the left column"], ...MOUSE_HELP] as HelpEntry[] : []),
        ] as HelpEntry[],
      },
      ...(focused
        ? [
            {
              name: "Code, Files focused",
              entries: [
                ["space", "fold or unfold the folder"],
                ["l", "unfold the folder"],
                ["h", "close an open folder, or go to the folder that holds the row"],
              ] as HelpEntry[],
            },
          ]
        : []),
      ...(inHistory
        ? [
            {
              name: "Code, History focused",
              entries: [
                ["j k, ↑ ↓", "move in the History list"],
                ["d u, ctrl-d ctrl-u", "half a page"],
                ["gg / G", "first / last commit"],
                ["enter", "open the selected commit's Diff beside its files"],
                ["tab / shift+tab", `switch to the Files pane or the ${pane}`],
                ["o / y", "open or copy the selected commit on GitHub"],
              ] as HelpEntry[],
            },
          ]
        : []),
      ...(commitOpen && !inHistory ? COMMIT_SECTIONS : []),
    ];
  }

  return {
    draw,
    key,
    refresh,
    checked,
    shownHead,
    shownFile,
    shownCommit,
    hints,
    pinnedHints,
    footer: (columns) => jump.footer(columns),
    help,
    forgetMouse: () => column.forgetMouse(),
    wantsMouse: () => column.columnShown() && !jump.isOpen(),
  };
}
