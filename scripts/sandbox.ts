// A private Forge View for agents: a store under .sandbox/, never the owner's ~/.forge-view. One
// sandbox per checkout (worktree).
//
//   bun run sandbox [--fresh] [owner/name ...]
//       The TUI in this terminal, on the sandbox store, tracking the given repositories, in Debug
//       mode: `ctrl-]` writes a Debug comment to .sandbox/debug/. --fresh deletes the sandbox store
//       first.
//
// The terminal is its surface, so it runs in the foreground until you quit it.

import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { type FrontEnd, frontEndsOn } from "../src/store/index.ts";

const root = join(import.meta.dir, "..");
const dir = join(root, ".sandbox");
const db = join(dir, "forge-view.db");

/**
 * Deletes the store `--fresh` starts over, unless a front end that is still running has it open:
 * removing the file under a live connection is the only thing that makes its next read a
 * `disk I/O error`. Returns the front ends that kept it, empty when it is gone.
 */
export function fresh(db: string): FrontEnd[] {
  const held = frontEndsOn(db);
  if (held.length) return held;
  for (const suffix of ["", "-wal", "-shm"]) rmSync(db + suffix, { force: true });
  return [];
}

/** Tracks the repositories named on the command line, each through the command line's own `track`. */
function track(repos: string[]): void {
  if (!repos.length) return;
  mkdirSync(dir, { recursive: true });
  for (const repo of repos) {
    const result = spawnSync("bun", ["src/main.ts", "track", repo], {
      cwd: root,
      env: { ...process.env, FORGE_VIEW_DB: db },
      stdio: "inherit",
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
  }
}

/** `bun run sandbox [--fresh] [owner/name ...]`: the TUI in this terminal, on the sandbox store. */
async function run(args: string[]): Promise<void> {
  if (args.includes("--fresh")) {
    const held = fresh(db);
    if (held.length) {
      const who = held.map((frontEnd) => `the TUI (pid ${frontEnd.pid})`);
      console.error(`refusing --fresh: ${who.join(", ")} still has this store open, so nothing was deleted — quit it first`);
      process.exit(1);
    }
  }
  track(args.filter((arg) => !arg.startsWith("--")));
  const child = spawn("bun", ["src/main.ts"], {
    cwd: root,
    // The sandbox is where an agent reports what it sees, so it is always in Debug mode: `ctrl-]`
    // writes the comment to `.sandbox/debug/`, beside the store `--fresh` starts over.
    env: { ...process.env, FORGE_VIEW_DB: db, FORGE_VIEW_DEBUG: "1" },
    stdio: "inherit",
  });
  process.exit(await new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1))));
}

if (import.meta.main) await run(process.argv.slice(2));
