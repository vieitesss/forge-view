// The Repository view's Code tab Files pane: one commit's whole file tree, read from the cache
// first and from GitHub only on a miss, after the README of the same commit has settled.

import { text, wrap, type Frame, type Rect } from "tui";

import type { Clock } from "../clock.ts";
import { commitTree } from "../commit-tree.ts";
import type { GhTransport, TreeEntry } from "../github/index.ts";
import { RateLimited } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import { drawPane, paneTitleWords, type TabTitle } from "./chrome.ts";
import type { PaneSink } from "./encode.ts";
import { buildTree, drawTreeRows, treeRows, type TreeNode, type TreeRow, type TreeScroll } from "./file-tree.ts";
import type { RefreshPoller } from "./screen.ts";

/** The Files pane's title on the Code tab: `F` opens it on a wide page, as `4` opens the Item's. */
export const FILES_TITLE: TabTitle = { number: "F", words: "Files" };

const LOADING = "loading…";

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

/** One commit's tree as the pane holds it, built once when the tree lands or the cache serves it. */
interface LoadedTree {
  sha: string;
  tree: TreeNode<TreeEntry>[];
  rows: TreeRow<TreeEntry>[];
  closed: Set<string>;
  scroll: TreeScroll;
}

/** The Files pane's read state: the tree on screen, the read on its way, and the failure to retry. */
export interface CodeFiles {
  /** Reads the cache for the commit on screen and starts a miss's read when the README has settled
   * and the page is wide; called on every draw so a width change picks up a cached tree at once. */
  sync(headSha: string | null, wide: boolean, settled: boolean, busy: boolean): void;
  /** Starts the tree read for `sha` after its README landed, when the page is wide. */
  readAfterReadme(sha: string): void;
  /** Retries a failed tree read for `sha` on the next head check; true when it answered. */
  retry(sha: string): boolean;
  /** Draws the pane: the tree, or the word that stands in its place. */
  draw(frame: Frame, box: Rect, log: PaneSink): void;
}

export function createCodeFiles(deps: CodeFilesDeps): CodeFiles {
  let loaded: LoadedTree | null = null;
  let failedFor: string | null = null;
  let reading: string | null = null;
  let wanted: string | null = null;
  let wide = false;
  let generation = 0;

  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);

  function foldAllFolders(nodes: readonly TreeNode<TreeEntry>[], closed: Set<string>): void {
    for (const node of nodes) {
      if (node.kind !== "folder") continue;
      closed.add(node.path);
      foldAllFolders(node.children, closed);
    }
  }

  function adopt(sha: string, tree: { entries: TreeEntry[] }): void {
    const closed = new Set<string>();
    const leaves = tree.entries.filter((entry) => entry.kind !== "folder").map((entry) => ({ path: entry.path, entry }));
    const nodes = buildTree(leaves);
    foldAllFolders(nodes, closed);
    loaded = { sha, tree: nodes, rows: treeRows(nodes, closed), closed, scroll: { cursor: 0, top: 0, page: 1 } };
    failedFor = null;
  }

  async function startRead(sha: string): Promise<void> {
    const mine = ++generation;
    reading = sha;
    failedFor = null;
    try {
      const tree = await commitTree(deps.store, deps.repo, sha, deps.githubTransport, deps.clock);
      if (mine !== generation || wanted !== sha || tree === null) return;
      adopt(sha, tree);
    } catch (failure) {
      if (mine !== generation || wanted !== sha) return;
      if (failure instanceof RateLimited) deps.poller.backOff(failure);
      failedFor = sha;
    } finally {
      if (mine === generation) {
        reading = null;
        deps.redraw();
      }
    }
  }

  function sync(headSha: string | null, nextWide: boolean, settled: boolean, busy: boolean): void {
    wide = nextWide;
    wanted = headSha;
    if (!wide || headSha === null || !isTracked()) return;
    if (loaded?.sha === headSha || reading === headSha) return;
    const cached = deps.store.getCommitTree(deps.repo, headSha);
    if (cached !== null) {
      adopt(headSha, cached.value);
      return;
    }
    if (settled && !busy && failedFor !== headSha) void startRead(headSha);
  }

  function readAfterReadme(sha: string): void {
    wanted = sha;
    if (!wide || !isTracked()) return;
    failedFor = null;
    if (loaded?.sha === sha) return;
    const cached = deps.store.getCommitTree(deps.repo, sha);
    if (cached !== null) {
      adopt(sha, cached.value);
      return;
    }
    if (reading !== sha) void startRead(sha);
  }

  function retry(sha: string): boolean {
    if (failedFor !== sha) return false;
    wanted = sha;
    failedFor = null;
    if (loaded?.sha === sha) {
      deps.redraw();
      return true;
    }
    const cached = deps.store.getCommitTree(deps.repo, sha);
    if (cached !== null) {
      adopt(sha, cached.value);
      deps.redraw();
      return true;
    }
    if (reading !== sha) void startRead(sha);
    return true;
  }

  /** One wrapped word in the pane's body, recorded as it is drawn. */
  function drawWord(frame: Frame, inner: Rect, words: string, log: PaneSink): void {
    if (inner.rows <= 0 || inner.columns <= 0) return;
    const muted = frame.styles.style(frame.theme.muted);
    for (const [offset, line] of wrap(words, inner.columns).slice(0, inner.rows).entries()) {
      text(frame, inner.x, inner.y + offset, line, muted, inner);
      log.line(line);
    }
  }

  function draw(frame: Frame, box: Rect, log: PaneSink): void {
    const border = paneTitleWords(FILES_TITLE);
    const roomy = box.columns >= 3 && box.rows >= 3;
    log.open("tree", box, roomy ? { bd: "s", t: border } : {});
    const inner = roomy ? drawPane(frame, box, { title: FILES_TITLE, focused: false }) : box;
    if (inner.rows <= 0 || inner.columns <= 0) return;
    if (loaded === null) {
      drawWord(frame, inner, LOADING, log);
      return;
    }
    drawTreeRows(frame, inner, loaded.rows, loaded.closed, loaded.scroll, inner.y, inner.rows, false, {
      row: (node, folded) => log.line(node.kind === "folder" ? [`${node.label}/`, folded ? "folded" : "open"] : node.path),
    });
    log.at({ cur: loaded.scroll.cursor });
  }

  return { sync, readAfterReadme, retry, draw };
}
