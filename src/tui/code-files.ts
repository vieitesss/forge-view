// The Repository view's Code tab Files pane: one commit's whole file tree, read from the cache
// first and from GitHub only on a miss, after the README of the same commit has settled.

import { text, wrap, type Frame, type Key, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import { commitTree } from "../commit-tree.ts";
import type { CommitTree, GhTransport, TreeEntry } from "../github/index.ts";
import { RateLimited } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import { drawPane, drawPaneMarks, drawWord, paneTitleWords, type TabTitle } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import { buildTree, clamp, drawTreeRows, markOf, treeKey, treeRows, type TreeNode, type TreeRow, type TreeScroll } from "./file-tree.ts";
import { pageOf } from "./page.ts";
import { palette } from "./palette.ts";
import type { RefreshPoller } from "./screen.ts";

/** The Files pane's title on the Code tab, as `4` is the Item's. */
export const FILES_TITLE: TabTitle = { number: "F", words: "Files" };

const LOADING = "loading…";
const SHORTENED = "GitHub shortened this list; some files are missing.";

/** What the Files pane reads: the cache, the poller that takes a rate limit, and the transport and
 * clock the tree read runs through. */
export interface CodeFilesDeps {
  store: Store;
  repo: string;
  poller: RefreshPoller;
  clock: Clock;
  redraw: () => void;
  githubTransport?: GhTransport;
}

/** The folder paths a merged row under `parentPath` stands for, from its first segment to its path. */
function mergedPaths(parentPath: string, path: string): string[] {
  const parts = path.split("/");
  const first = parentPath === "" ? 0 : parentPath.split("/").length;
  const paths: string[] = [];
  let at = "";
  for (const [index, part] of parts.entries()) {
    at = at === "" ? part! : `${at}/${part}`;
    if (index >= first) paths.push(at);
  }
  return paths;
}

/** The row that marks `oldPath` in `rows`, or the nearest folder that still holds it. */
function keptCursor(rows: readonly TreeRow<TreeEntry>[], oldPath: string | null, oldCursor: number): number {
  if (oldPath === null || rows.length === 0) return 0;
  const own = rows.findIndex((row) => row.node.path === oldPath);
  if (own >= 0) return own;
  return markOf(rows, oldPath) ?? clamp(oldCursor, rows.length - 1);
}

/** One commit's tree as the pane holds it, built once when the tree lands or the cache serves it. */
interface LoadedTree {
  sha: string;
  tree: TreeNode<TreeEntry>[];
  entries: Map<string, TreeEntry>;
  rows: TreeRow<TreeEntry>[];
  closed: Set<string>;
  scroll: TreeScroll;
  truncated: boolean;
}

/** The Files pane's read state: the tree on screen, the read on its way, and the failure to retry. */
export interface CodeFiles {
  /** The commit whose tree is loaded, or null while none is. */
  loadedSha(): string | null;
  /** Whether `sha`'s tree is on hand or its read failed (including a back-off deferral). */
  settled(sha: string): boolean;
  /** The entry at `path` in the loaded tree, or null when the tree lacks it or is not loaded. */
  entry(path: string): TreeEntry | null;
  /** Whether GitHub truncated the loaded tree, so a path it lacks may still exist. */
  loadedTruncated(): boolean;
  /** Reads the cache for the commit on screen and starts a miss's read when `ready` (the README has
   * settled and no head read is in flight); called on every draw so a cached tree is picked up at
   * once. */
  sync(headSha: string | null, ready: boolean): void;
  /** Starts the tree read for `sha` after its README landed, settling once its tree is on hand. */
  readAfterReadme(sha: string): Promise<void>;
  /** Retries a failed tree read for `sha` on the next head check. */
  retry(sha: string): void;
  /** Drops the tree when the repository has no commits or is no longer tracked. */
  clear(): void;
  /** Draws the pane: the tree, or the word that stands in its place; `baseWord` overrides the tree
   * when the page has no commit to show, and `focused` draws its heavy border and cursor band. */
  draw(frame: Frame, box: Rect, log: PaneSink, baseWord: string | null, focused?: boolean): void;
  /** Applies the tree's keys; `open` hears a file's `enter` or `l`. False when it is not one of them. */
  key(input: Key, open?: (entry: TreeEntry, path: string) => void): boolean;
  /** `gg`: the cursor to the first row. */
  top(): true;
}

export function createCodeFiles(deps: CodeFilesDeps): CodeFiles {
  let loaded: LoadedTree | null = null;
  let failedFor: string | null = null;
  let failedMessage: string | null = null;
  let reading: string | null = null;
  let pending: Promise<void> | null = null;
  let wanted: string | null = null;
  let generation = 0;

  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);

  function adopt(sha: string, tree: CommitTree): void {
    const before = loaded;
    const oldRow = before === null ? null : before.rows[clamp(before.scroll.cursor, before.rows.length - 1)];
    const oldPath = oldRow?.node.path ?? null;
    // Every folder the old tree held, including those under a closed row, mapped to the open state
    // of the row it stood in. Each folder is visited once, so this grows with the folder count.
    const oldOpen = new Map<string, boolean>();
    if (before !== null) {
      const record = (list: readonly TreeNode<TreeEntry>[], parentPath: string): void => {
        for (const node of list) {
          if (node.kind !== "folder") continue;
          const open = !before.closed.has(node.path);
          for (const path of mergedPaths(parentPath, node.path)) oldOpen.set(path, open);
          record(node.children, node.path);
        }
      };
      record(before.tree, "");
    }
    const leaves = tree.entries.filter((entry) => entry.kind !== "folder").map((entry) => ({ path: entry.path, entry }));
    const nodes = buildTree(leaves);
    const closed = new Set<string>();
    // A row keeps what its folders had before; a merged row is open only when every folder chain it
    // came from was open, and a row with a new folder folds.
    const foldNew = (list: readonly TreeNode<TreeEntry>[], parentPath: string): void => {
      for (const node of list) {
        if (node.kind !== "folder") continue;
        const open = mergedPaths(parentPath, node.path).every((path) => oldOpen.get(path) === true);
        if (!open) closed.add(node.path);
        foldNew(node.children, node.path);
      }
    };
    foldNew(nodes, "");
    const rows = treeRows(nodes, closed);
    const cursor = keptCursor(rows, oldPath, before?.scroll.cursor ?? 0);
    const top = before === null ? 0 : Math.max(0, before.scroll.top + cursor - before.scroll.cursor);
    loaded = {
      sha,
      tree: nodes,
      entries: new Map(leaves.map((leaf) => [leaf.path, leaf.entry])),
      rows,
      closed,
      scroll: { cursor, top, page: before?.scroll.page ?? 1 },
      truncated: tree.truncated,
    };
    failedFor = null;
    failedMessage = null;
  }

  /** Adopts the cached tree for `sha` when there is one; true when it did. */
  function adoptCached(sha: string): boolean {
    const cached = deps.store.getCommitTree(deps.repo, sha);
    if (cached === null) return false;
    adopt(sha, cached.value);
    return true;
  }

  function startRead(sha: string): Promise<void> {
    if (deps.poller.status().backedOffUntil !== null) {
      // No tree request leaves while the poller is backed off. Remember the tree wants a read so
      // the first head check after the back-off retries it.
      if (failedFor !== sha) {
        failedFor = sha;
        failedMessage = null;
      }
      return Promise.resolve();
    }
    const mine = ++generation;
    reading = sha;
    failedFor = null;
    failedMessage = null;
    const run = (async (): Promise<void> => {
      try {
        const tree = await commitTree(deps.store, deps.repo, sha, deps.githubTransport, deps.clock);
        if (mine !== generation || wanted !== sha || tree === null) return;
        adopt(sha, tree);
      } catch (failure) {
        if (mine !== generation || wanted !== sha) return;
        if (failure instanceof RateLimited) deps.poller.backOff(failure);
        failedFor = sha;
        failedMessage = failure instanceof Error ? failure.message : String(failure);
      } finally {
        if (mine === generation) {
          reading = null;
          pending = null;
          deps.redraw();
        }
      }
    })();
    pending = run;
    return run;
  }

  function sync(headSha: string | null, ready: boolean): void {
    wanted = headSha;
    if (headSha === null || !isTracked()) return;
    if (loaded?.sha === headSha || reading === headSha) return;
    if (adoptCached(headSha)) return;
    if (ready && failedFor !== headSha) void startRead(headSha);
  }

  function readAfterReadme(sha: string): Promise<void> {
    wanted = sha;
    if (!isTracked()) return Promise.resolve();
    if (loaded?.sha === sha) {
      failedFor = null;
      failedMessage = null;
      return Promise.resolve();
    }
    if (adoptCached(sha)) return Promise.resolve();
    if (reading !== sha) return startRead(sha);
    return pending ?? Promise.resolve();
  }

  function retry(sha: string): void {
    if (failedFor !== sha) return;
    wanted = sha;
    if (loaded?.sha === sha) {
      failedFor = null;
      failedMessage = null;
      deps.redraw();
      return;
    }
    if (adoptCached(sha)) {
      deps.redraw();
      return;
    }
    if (reading !== sha) void startRead(sha);
  }

  function clear(): void {
    generation += 1;
    loaded = null;
    failedFor = null;
    failedMessage = null;
    reading = null;
    pending = null;
    wanted = null;
  }

  function key(input: Key, open?: (entry: TreeEntry, path: string) => void): boolean {
    if (loaded === null) return false;
    const folded = loaded.closed.size;
    const handled = treeKey(loaded.rows, loaded.scroll, loaded.closed, input, {
      open: (node) => open?.(node.entry, node.path),
    });
    if (handled && loaded.closed.size !== folded) loaded.rows = treeRows(loaded.tree, loaded.closed);
    return handled;
  }

  function top(): true {
    if (loaded !== null) {
      loaded.scroll.cursor = 0;
      loaded.scroll.top = 0;
    }
    return true;
  }

  /** Keeps the tree's cursor in sight and its page a half-screen of the rows drawn. */
  function settleTree(loaded: LoadedTree, height: number): void {
    const last = Math.max(0, loaded.rows.length - 1);
    loaded.scroll.page = pageOf(height);
    loaded.scroll.cursor = clamp(loaded.scroll.cursor, last);
    if (loaded.scroll.cursor < loaded.scroll.top) loaded.scroll.top = loaded.scroll.cursor;
    if (loaded.scroll.cursor >= loaded.scroll.top + height) loaded.scroll.top = loaded.scroll.cursor - height + 1;
    loaded.scroll.top = clamp(loaded.scroll.top, Math.max(0, loaded.rows.length - height));
  }

  function draw(frame: Frame, box: Rect, log: PaneSink, baseWord: string | null, focused = false): void {
    const border = paneTitleWords(FILES_TITLE);
    const roomy = box.columns >= 3 && box.rows >= 3;
    log.open("tree", box, roomy ? { bd: "s", t: border } : {});
    const inner = roomy ? drawPane(frame, box, { title: FILES_TITLE, focused }) : box;
    if (inner.rows <= 0 || inner.columns <= 0) return;
    if (baseWord !== null) {
      drawWord(frame, inner, baseWord, log);
      return;
    }
    if (loaded === null) {
      if (failedFor !== null && failedFor === wanted && failedMessage !== null) {
        drawWord(frame, inner, `could not load the files: ${failedMessage}`, log, "bad");
      } else {
        drawWord(frame, inner, LOADING, log);
      }
      return;
    }
    const notes: { words: string; tone: "bad" | "wait" }[] = [];
    if (failedFor !== null && failedFor === wanted && loaded.sha !== wanted && failedMessage !== null) {
      notes.push({ words: `could not load the files: ${failedMessage}`, tone: "bad" });
    }
    if (loaded.truncated) notes.push({ words: SHORTENED, tone: "wait" });
    const noteLines = notes
      .flatMap((note) => wrap(note.words, inner.columns).map((line) => ({ line, tone: note.tone })))
      .slice(0, inner.rows);
    const rowsHeight = inner.rows - noteLines.length;
    if (rowsHeight > 0) {
      settleTree(loaded, rowsHeight);
      drawTreeRows(frame, inner, loaded.rows, loaded.closed, loaded.scroll, inner.y, rowsHeight, focused, {
        row: (node, folded) => log.line(node.kind === "folder" ? [`${node.label}/`, folded ? "folded" : "open"] : node.path),
      });
      log.at({ cur: loaded.scroll.cursor });
      if (roomy) {
        drawPaneMarks(frame, box, {
          title: border,
          above: loaded.scroll.top,
          below: Math.max(0, loaded.rows.length - loaded.scroll.top - rowsHeight),
        });
      }
    }
    noteLines.forEach((note, offset) => {
      const style = frame.styles.style({ fg: palette().tone[note.tone] });
      text(frame, inner.x, inner.y + rowsHeight + offset, note.line, style, inner);
      log.line(note.line);
    });
  }

  return {
    loadedSha: () => loaded?.sha ?? null,
    settled: (sha) => loaded?.sha === sha || failedFor === sha,
    entry: (path) => loaded?.entries.get(path) ?? null,
    loadedTruncated: () => loaded?.truncated ?? false,
    sync,
    readAfterReadme,
    retry,
    clear,
    draw,
    key,
    top,
  };
}
