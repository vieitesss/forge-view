// A private Forge View for agents: an OS-picked port and a store under .sandbox/, never the
// owner's server on 127.0.0.1:4747 or ~/.forge-view. One sandbox per checkout (worktree).
//
//   bun run sandbox [start] [owner/name ...] [--review] [--fresh]
//       Start in the background (or reuse the running one), track the given repositories,
//       print the URL. --fresh deletes the sandbox store first; --review mounts the overlay.
//   bun run sandbox stop      Stop this checkout's sandbox, and only it.
//   bun run sandbox status    Print the URL, or "not running".
//   bun run sandbox tui [owner/name ...]
//       The TUI in this terminal, on the sandbox store: the terminal is its surface, so it runs in
//       the foreground until you quit it, beside the sandbox server if one is up.
//
// The server's output goes to .sandbox/server.log. Inside Rex, start also follows that log in a
// minimized floating pane in the caller's tab, and stop closes the pane.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type FrontEnd, frontEndsOn, live } from "../src/store/front-end.ts";

const root = join(import.meta.dir, "..");
const dir = join(root, ".sandbox");
const db = join(dir, "forge-view.db");
const log = join(dir, "server.log");
const pidFile = join(dir, "pid");
const urlFile = join(dir, "url");
const paneFile = join(dir, "pane.json");
const STARTUP_MS = 60_000;
const EXIT_MS = 5_000;
const EXIT_POLL_MS = 50;

function running(): { pid: number; url: string } | null {
  if (!existsSync(pidFile) || !existsSync(urlFile)) return null;
  const pid = Number(readFileSync(pidFile, "utf8"));
  try {
    process.kill(pid, 0);
  } catch {
    return null;
  }
  return { pid, url: readFileSync(urlFile, "utf8").trim() };
}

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

/** Waits for a process to be gone, at most `ms`: a server told to stop is not gone the moment it is. */
export async function exitWithin(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!live(pid)) return true;
    await Bun.sleep(EXIT_POLL_MS);
  }
  return !live(pid);
}

async function stop(): Promise<void> {
  const current = running();
  if (current) {
    process.kill(current.pid, "SIGTERM");
    // The server releases the store on its way out: `--fresh` deletes it only once it is gone.
    const gone = await exitWithin(current.pid, EXIT_MS);
    console.log(`stopped sandbox (pid ${current.pid})${gone ? "" : " — it did not exit within 5s"}`);
  } else {
    console.log("not running");
  }
  rmSync(pidFile, { force: true });
  rmSync(urlFile, { force: true });
  closePane();
}

async function start(args: string[]): Promise<void> {
  const repos = args.filter((arg) => !arg.startsWith("--"));
  const flags = args.filter((arg) => arg.startsWith("--"));
  const serverFlags = flags.filter((flag) => flag !== "--fresh");

  if (flags.includes("--fresh") || serverFlags.length) await stop();
  else {
    const current = running();
    if (current) {
      track(repos);
      console.log(current.url);
      return;
    }
  }
  mkdirSync(dir, { recursive: true });
  if (flags.includes("--fresh")) {
    const held = fresh(db);
    if (held.length) {
      const who = held.map((frontEnd) => `${frontEnd.kind === "web" ? "the website" : "the TUI"} (pid ${frontEnd.pid})`);
      console.error(`refusing --fresh: ${who.join(", ")} still has this store open, so nothing was deleted — quit it first`);
      process.exit(1);
    }
  }
  track(repos);

  const out = openSync(log, "w");
  const child = spawn("bun", ["src/main.ts", ...serverFlags], {
    cwd: root,
    env: { ...process.env, PORT: "0", FORGE_VIEW_DB: db },
    detached: true,
    stdio: ["ignore", out, out],
  });
  child.unref();
  if (!child.pid) throw new Error("could not start bun src/main.ts");
  writeFileSync(pidFile, String(child.pid));

  const deadline = Date.now() + STARTUP_MS;
  while (Date.now() < deadline) {
    const match = readFileSync(log, "utf8").match(/Forge View on (http:\/\/\S+)/);
    if (match?.[1]) {
      writeFileSync(urlFile, match[1]);
      openPane();
      console.log(match[1]);
      return;
    }
    if (!running() && child.exitCode !== null) break;
    await Bun.sleep(200);
  }
  console.error(`sandbox did not start within ${STARTUP_MS / 1000}s; see ${log}`);
  await stop();
  process.exit(1);
}

/**
 * The TUI in this terminal, on the sandbox store: never the owner's ~/.forge-view, and never a
 * second store of its own. It stays in the foreground until the owner quits it, and leaves this
 * checkout's sandbox server alone: two front ends on one store only warn.
 */
async function tui(args: string[]): Promise<void> {
  track(args.filter((arg) => !arg.startsWith("--")));
  const child = spawn("bun", ["src/main.ts", "tui"], {
    cwd: root,
    env: { ...process.env, FORGE_VIEW_DB: db },
    stdio: "inherit",
  });
  process.exit(await new Promise<number>((resolve) => child.on("exit", (code) => resolve(code ?? 1))));
}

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

/** `bun run sandbox <command> ...`: the command line, which a test that imports this file never runs. */
async function cli(): Promise<void> {
  const [command = "start", ...rest] = process.argv.slice(2);
  if (command === "stop") await stop();
  else if (command === "status") console.log(running()?.url ?? "not running");
  else if (command === "tui") await tui(rest);
  else if (command === "start") await start(rest);
  else await start([command, ...rest]);
}

function rex(...args: string[]): string | null {
  const result = spawnSync("rex", args, { encoding: "utf8" });
  if (result.status === 0) return result.stdout;
  console.error(`rex ${args[0]} ${args[1] ?? ""}: ${(result.stderr || result.error?.message || "").trim()}`);
  return null;
}

/** Follows the server log in a minimized floating pane in the tab of the Rex block that ran this. */
function openPane(): void {
  const anchor = process.env.REX_BLOCK;
  if (!anchor) return;
  const created = rex("run", "-b", anchor, "--split=below", "--focus=false", "--label", "forge-view sandbox",
    "--json", "--shell=none", "--", "/usr/bin/tail", "-n", "+1", "-F", log);
  const block: string | undefined = created ? JSON.parse(created).block_ids?.[0] : undefined;
  if (!block) return;
  const floated = rex("api", "call", "-s", anchor, "session.float_block",
    JSON.stringify({ block_id: block, bounds: [0.5, 0.5, 0.48, 0.45] }));
  const layer: string | undefined = floated ? JSON.parse(floated).layer_id : undefined;
  if (!layer) {
    rex("block", "close", block);
    return;
  }
  rex("api", "call", "-s", anchor, "session.set_layer_state", JSON.stringify({ layer_id: layer, state: "minimized" }));
  writeFileSync(paneFile, JSON.stringify({ anchor, layer }));
}

function closePane(): void {
  if (!existsSync(paneFile)) return;
  const { anchor, layer } = JSON.parse(readFileSync(paneFile, "utf8"));
  rmSync(paneFile, { force: true });
  spawnSync("rex", ["api", "call", "-s", anchor, "session.close_layer", JSON.stringify({ layer_id: layer })]);
}

if (import.meta.main) await cli();
