// The Repository view's Code tab open commit: the commit History opened and its Diff, read through
// src/commit-files.ts and built by src/tui/commit-diff.ts. It sits beside src/tui/code-file.ts: only
// one file or one commit is open on the right at a time, and the page closes it on leaving.

import type { Clock } from "../clock.ts";
import type { GhTransport, HistoryCommit } from "../github/index.ts";
import type { Notice } from "./chrome.ts";
import type { Rect } from "tui";
import type { Store } from "../store/index.ts";
import { createCommitDiffs } from "./commit-diff.ts";
import type { DiffView } from "./diff-view.ts";
import type { RefreshPoller } from "./screen.ts";

/** What the open commit reads through: the store, GitHub and the Clock, the poller that backs off,
 * and the page's own redraw and notice. */
export interface CodeCommitDeps {
  store: Store;
  repo: string;
  poller: Pick<RefreshPoller, "status" | "backOff">;
  clock: Clock;
  redraw: () => void;
  emitNotice: (notice: Notice) => void;
  githubTransport?: GhTransport;
}

export interface CodeCommit {
  /** Opens a commit's Diff: files already cached draw at once, a miss is read unless backed off. */
  open(commit: HistoryCommit): void;
  /** Closes the open commit and drops its view. */
  close(): void;
  isOpen(): boolean;
  /** The open commit, or null. */
  commit(): HistoryCommit | null;
  /** Its Diff view once its files are cached, or null while they load or failed. */
  view(): DiffView | null;
  /** Why its read failed, or null. */
  error(): string | null;
  /** The right pane's title: `commit SHORTSHA`. */
  title(): string | null;
  /** Retries a failed read, unless backed off or already cached. */
  retry(): void;
}

/** The blank rows left above a commit's Diff for its message, author, age and pull request. */
export const COMMIT_HEADER_ROWS = 3;

/** The right pane's boxes while a commit is open: the blank header band the next build fills, and
 * the Diff under it. A short pane leaves the whole rect to the Diff. */
export function commitRects(box: Rect): { header: Rect; diff: Rect } {
  const rows = box.rows >= 6 ? Math.min(COMMIT_HEADER_ROWS, box.rows - 4) : 0;
  return {
    header: { ...box, rows },
    diff: { ...box, y: box.y + rows, rows: box.rows - rows },
  };
}

export function createCodeCommit(deps: CodeCommitDeps): CodeCommit {
  const diffs = createCommitDiffs({
    store: deps.store,
    repo: deps.repo,
    clock: deps.clock,
    redraw: deps.redraw,
    emitNotice: deps.emitNotice,
    githubTransport: deps.githubTransport,
    backOff: (failure) => deps.poller.backOff(failure),
  });
  let current: HistoryCommit | null = null;
  let cachedView: DiffView | null = null;

  function ask(commit: HistoryCommit): void {
    if (deps.poller.status().backedOffUntil !== null) return;
    diffs.ask(commit);
  }

  function open(commit: HistoryCommit): void {
    if (current?.oid === commit.oid) {
      diffs.show(commit);
      ask(commit);
      return;
    }
    current = commit;
    cachedView = null;
    diffs.show(commit);
    ask(commit);
  }

  function close(): void {
    current = null;
    cachedView = null;
    diffs.show(null);
  }

  function retry(): void {
    if (current === null) return;
    if (deps.poller.status().backedOffUntil !== null) return;
    if (deps.store.getCommitFiles(deps.repo, current.oid) !== null) return;
    diffs.ask(current);
  }

  function view(): DiffView | null {
    if (current === null) return null;
    if (cachedView !== null) return cachedView;
    cachedView = diffs.view(current, { comments: [], notes: null });
    return cachedView;
  }

  return {
    open,
    close,
    isOpen: () => current !== null,
    commit: () => current,
    view,
    error: () => (current === null ? null : diffs.errorOf(current)),
    title: () => (current === null ? null : `commit ${current.abbreviatedOid || current.oid.slice(0, 7)}`),
    retry,
  };
}
