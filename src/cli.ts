// Allowlist management from the command line. There is no UI for it: the owner edits the
// Allowlist with `track`, `untrack` and `list`.

import { repoId } from "./repo-id.ts";
import type { Store } from "./store/index.ts";

/**
 * Runs `track owner/name`, `untrack owner/name` or `list` against the store and returns the
 * lines to print. Returns null when `args` is not an Allowlist command (the app starts
 * instead). Throws on a bad repository name or missing argument.
 */
export function allowlistCommand(store: Store, args: string[]): string[] | null {
  const [command, name, ...extra] = args;
  switch (command) {
    case "track":
    case "untrack": {
      if (!name || extra.length) throw new Error(`usage: ${command} owner/name`);
      const id = repoId(name);
      if (command === "track") store.track(id);
      else store.untrack(id);
      return [`${command === "track" ? "tracking" : "untracked"} ${id}`];
    }
    case "list":
      return store.trackedRepositories();
    default:
      return null;
  }
}
