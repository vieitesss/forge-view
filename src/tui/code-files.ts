// The Repository view's Code tab Files pane: one commit's whole file tree, read from the cache
// first and from GitHub only on a miss, after the README of the same commit has settled.

import type { Clock } from "../clock.ts";
import { commitTree } from "../commit-tree.ts";
import type { GhTransport } from "../github/index.ts";
import { RateLimited } from "../github/index.ts";
import type { Store } from "../store/index.ts";
import type { RefreshPoller } from "./screen.ts";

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

/** The Files pane's read state: the commit whose tree is on screen and the read on its way. */
export interface CodeFiles {
  /** Reads the cache for the commit on screen and starts a miss's read when the README has settled
   * and the page is wide; called on every draw so a width change picks up a cached tree at once. */
  sync(headSha: string | null, wide: boolean, settled: boolean, busy: boolean): void;
  /** Starts the tree read for `sha` after its README landed, when the page is wide. */
  readAfterReadme(sha: string): void;
  /** Retries a failed tree read for `sha` on the next head check; true when it answered. */
  retry(sha: string): boolean;
}

export function createCodeFiles(deps: CodeFilesDeps): CodeFiles {
  let loadedSha: string | null = null;
  let failedFor: string | null = null;
  let reading: string | null = null;
  let wanted: string | null = null;
  let wide = false;
  let generation = 0;

  const isTracked = (): boolean => deps.store.trackedRepositories().includes(deps.repo);

  async function startRead(sha: string): Promise<void> {
    const mine = ++generation;
    reading = sha;
    try {
      const tree = await commitTree(deps.store, deps.repo, sha, deps.githubTransport, deps.clock);
      if (mine !== generation || wanted !== sha || tree === null) return;
      loadedSha = sha;
      failedFor = null;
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
    if (loadedSha === headSha || reading === headSha) return;
    const cached = deps.store.getCommitTree(deps.repo, headSha);
    if (cached !== null) {
      loadedSha = headSha;
      return;
    }
    if (settled && !busy && failedFor !== headSha) void startRead(headSha);
  }

  function readAfterReadme(sha: string): void {
    wanted = sha;
    if (!wide || !isTracked()) return;
    failedFor = null;
    if (loadedSha === sha) return;
    const cached = deps.store.getCommitTree(deps.repo, sha);
    if (cached !== null) {
      loadedSha = sha;
      return;
    }
    if (reading !== sha) void startRead(sha);
  }

  function retry(sha: string): boolean {
    if (failedFor !== sha) return false;
    wanted = sha;
    failedFor = null;
    if (loadedSha === sha) {
      deps.redraw();
      return true;
    }
    const cached = deps.store.getCommitTree(deps.repo, sha);
    if (cached !== null) {
      loadedSha = sha;
      deps.redraw();
      return true;
    }
    if (reading !== sha) void startRead(sha);
    return true;
  }

  return { sync, readAfterReadme, retry };
}
