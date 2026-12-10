// The command line: `fv` with no command serves the website, `tui` runs the terminal front end
// on the same store, `track`, `untrack` and `list` manage the Allowlist, and `help` prints the
// usage. Tracking is also on the website, from Search and from a repository's "not tracked"
// page, and untracking from a repository's sidebar entry; only listing is here, for now.

import { spawnRunner, type GhRunner } from "./github/index.ts";
import { repoId } from "./repo-id.ts";
import type { Store } from "./store/index.ts";
import { track } from "./track.ts";

export const USAGE = `usage: fv [command] [--review]

Commands:
  (none)              serve the website on 127.0.0.1:PORT
  tui                 run the terminal front end on the same store
  track owner/name    add a repository to the Allowlist
  untrack owner/name  remove a repository from the Allowlist
  list                print the Tracked Repositories

Flags:
  --review            mount the review feedback overlay
  -h, --help          print this usage

Environment:
  PORT                port for the website (default 4747)
  FORGE_VIEW_DB       store path (default ~/.forge-view/forge-view.db)`;

/** What the command line asked for, read before any of it runs. */
export type Invocation =
  | { kind: "serve"; review: boolean }
  | { kind: "tui" }
  | { kind: "allowlist"; args: string[] }
  | { kind: "usage" }
  | { kind: "unknown"; command: string };

/**
 * Reads the arguments into what to run, so that a bad word is a message and an exit code rather
 * than a server on the port. `--review` is a flag wherever it appears, never a command.
 */
export function parseInvocation(args: string[]): Invocation {
  const review = args.includes("--review");
  const rest = args.filter((arg) => arg !== "--review");
  const [command, ...extra] = rest;
  if (command === undefined) return { kind: "serve", review };
  if (command === "help" || command === "-h" || command === "--help") return { kind: "usage" };
  if (command === "tui") return extra[0] === undefined ? { kind: "tui" } : { kind: "unknown", command: extra[0] };
  if (command === "track" || command === "untrack" || command === "list") return { kind: "allowlist", args };
  return { kind: "unknown", command };
}

/**
 * Runs `track owner/name`, `untrack owner/name` or `list` against the store and returns the
 * lines to print. Throws on a bad repository name, a missing argument, or a repository GitHub
 * does not have. `parseInvocation` decides which of these a command line asks for.
 */
export async function allowlistCommand(store: Store, args: string[], runner: GhRunner = spawnRunner): Promise<string[]> {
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
      throw new Error(`unknown command: ${command}`);
  }
}
