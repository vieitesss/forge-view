// A commit's Diff: its changed files, read from the cache or GitHub, the error a failed read left,
// and the view built from them. A page with a repository and a commit uses it; it knows nothing of an Item.

import type { Clock } from "../clock.ts";
import { commitFiles } from "../commit-files.ts";
import { defaultTransport, RateLimited, type Commit, type CommitFiles, type GhTransport } from "../github/index.ts";
import type { DiffComment } from "../notes.ts";
import type { Store } from "../store/index.ts";
import { errorNotice, type Notice } from "./chrome.ts";
import type { CommitSection } from "./commit-info.ts";
import { createDiffView, type DiffView, type NoteActions } from "./diff-view.ts";

/** What a commit's read needs from the page: where it lives, and how the page hears it landed. */
export interface CommitDiffDeps {
  store: Store;
  repo: string;
  /** GitHub's transport for the read, and the page's clock for the error notice. */
  githubTransport?: GhTransport;
  clock: Clock;
  /** Asks the page to draw again when a read lands while its commit is still the one shown. */
  redraw: () => void;
  /** Hands a timed notice to the app: the page's own, so an error clears a held footer line too. */
  emitNotice: (notice: Notice) => void;
  /** Asks the poller to back off when a read meets a rate limit. */
  backOff?: (failure: RateLimited) => void;
}

/** What the caller's Notes add to a commit's Diff: its boxes, and what it writes Notes through. */
export interface CommitDiffOptions {
  /** The commit's boxes, placed by the caller's Notes on its files with its parent. */
  comments?: readonly DiffComment[];
  /** What the commit's Diff writes Notes through; null or absent for a page with no Notes. */
  notes?: NoteActions | null;
  /** The Code tab commit's section above its files. */
  section?: CommitSection | null;
}

export interface CommitDiffs {
  /** The commit's cached row, or null while its files have not been read. */
  read(commit: Commit): CommitFiles | null;
  /** Why the commit's read did not arrive, by sha, until the commit is asked for again. */
  errorOf(commit: Commit): string | null;
  /** Marks which commit the page shows: a read redraws only while its commit is still that one. */
  show(commit: Commit | null): void;
  /** Asks for the commit's changed files through `commitFiles`, which reads the cache for a sha it
   * already holds and only fetches a new one; the first request for a sha wins and a second `enter`
   * waits for it. The cache answers the next draw; a failure is the body's to say. */
  ask(commit: Commit): void;
  /** The commit's Diff view built from its cached files, or null before its read lands. */
  view(commit: Commit, options?: CommitDiffOptions): DiffView | null;
}

/** A repository's commit reads: the cache, the reads in flight, and the error each left behind. */
export function createCommitDiffs(deps: CommitDiffDeps): CommitDiffs {
  const { store, repo } = deps;
  /** The reads in flight, by sha: a second `enter` on the same commit waits for the first instead
   * of asking GitHub for it twice. */
  const pending = new Map<string, Promise<void>>();
  /** Why a read failed, by sha, until that commit is asked for again. */
  const errors = new Map<string, string>();
  /** The sha of the commit the page shows; a read only redraws the page while its commit is it. */
  let shown: string | null = null;
  const read = (commit: Commit): CommitFiles | null => store.getCommitFiles(repo, commit.oid)?.value ?? null;
  const isShown = (sha: string): boolean => shown === sha;

  const ask = (commit: Commit): void => {
    const sha = commit.oid;
    errors.delete(sha);
    if (pending.has(sha)) return;
    const leaving = (): void => {
      pending.delete(sha);
      if (isShown(sha)) deps.redraw();
    };
    const work = commitFiles(store, repo, sha, deps.githubTransport ?? defaultTransport, deps.clock)
      .then((files) => {
        if (files !== null) return;
        if (isShown(sha)) {
          const message = `${repo} is not tracked`;
          errors.set(sha, message);
          deps.emitNotice(errorNotice(deps.clock, `could not load commit: ${message}`));
        }
      })
      .catch((error: unknown) => {
        if (error instanceof RateLimited) deps.backOff?.(error);
        if (isShown(sha)) {
          const message = error instanceof Error ? error.message : String(error);
          errors.set(sha, message);
          deps.emitNotice(errorNotice(deps.clock, `could not load commit: ${message}`));
        }
      })
      .finally(leaving);
    pending.set(sha, work);
  };

  return {
    read,
    errorOf: (commit) => errors.get(commit.oid) ?? null,
    show: (commit) => {
      shown = commit?.oid ?? null;
    },
    ask,
    view: (commit, options = {}) => {
      const cached = read(commit);
      if (cached === null) return null;
      return createDiffView({ kind: "commit", commit }, cached.files, {
        settings: store,
        repo,
        commit: commit.oid,
        comments: options.comments ?? [],
        head: commit.oid,
        oldAnchor: cached.parent,
        notes: options.notes ?? null,
        section: options.section ?? null,
      });
    },
  };
}
