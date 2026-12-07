// Allowlist management from the command line: `track`, `untrack` and `list`. Tracking is also
// on the website, from Search and from a repository's "not tracked" page, and untracking from a
// repository's sidebar entry; only listing is here, for now.

import { spawnRunner, type GhRunner } from "./github/index.ts";
import { repoId } from "./repo-id.ts";
import type { Store } from "./store/index.ts";
import { track } from "./track.ts";

/**
 * Runs `track owner/name`, `untrack owner/name` or `list` against the store and returns the
 * lines to print. Returns null when `args` is not an Allowlist command (the app starts
 * instead). Throws on a bad repository name, a missing argument, or a repository GitHub does
 * not have.
 */
export async function allowlistCommand(store: Store, args: string[], runner: GhRunner = spawnRunner): Promise<string[] | null> {
  const [command, name, ...extra] = args;
  switch (command) {
    case "track": {
      if (!name || extra.length) throw new Error("usage: track owner/name");
      const tracked = await track(store, name, runner);
      if (tracked.status !== "tracked") throw new Error(tracked.message);
      return [tracked.repo];
    }
    case "untrack": {
      if (!name || extra.length) throw new Error("usage: untrack owner/name");
      const id = repoId(name);
      store.untrack(id);
      return [`untracked ${id}`];
    }
    case "list":
      return store.trackedRepositories();
    default:
      return null;
  }
}
