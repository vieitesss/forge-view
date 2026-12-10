// What `bun run start` runs: a supervisor that keeps the server up across edits and merges.
// Anything under src/ changing restarts `bun src/main.ts` with this script's own arguments, so
// `bun run start --review` previews and reloads too. Open tabs follow by polling the server's
// Boot Id (src/web/client/reload.ts). `bun src/main.ts` still runs the server with no watcher.

import { spawn, type Subprocess } from "bun";
import { watch } from "node:fs";
import { resolve } from "node:path";

const SRC = resolve(import.meta.dir, "../src");
const MAIN = resolve(SRC, "main.ts");
const DEBOUNCE_MS = 300;

/** Whether a path the watcher reported is code a restart would pick up: a test file is not. */
export const isWatched = (path: string): boolean => !path.endsWith(".test.ts");

/**
 * Whether a server that exited without this watcher asking is a shutdown, not a crash. `just
 * preview` stops whatever listens on PORT — the server, not the watcher — so exit 0 means stop
 * here too, or this watcher would later respawn a server that fights the new one for the port.
 * A crash (1) or a signal (null) leaves the source's problem to the source: wait for a change.
 */
export const gracefulExit = (code: number | null): boolean => code === 0;

/** Starts a timer and returns its cancel; injected so a test never waits, as `app.ts`'s tick is. */
export type SetTimer = (run: () => void, ms: number) => () => void;

const realTimer: SetTimer = (run, ms) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/**
 * Collects the changes of one burst into a single restart. The burst's first path names it in the
 * log, and a merge that touches many files still restarts once.
 */
export function debounce(restart: (path: string) => void, ms: number, timer: SetTimer = realTimer): (path: string) => void {
  let cancel: (() => void) | undefined;
  let first = "";
  return (path) => {
    if (!isWatched(path)) return;
    if (cancel === undefined) first = path;
    cancel?.();
    cancel = timer(() => {
      cancel = undefined;
      restart(first);
    }, ms);
  };
}

function main(): void {
  let child: Subprocess | null = null;
  let stopping = false;
  /** One restart at a time: a change that lands during one waits for it, then restarts again. */
  let restarting: Promise<void> = Promise.resolve();

  const start = (): void => {
    const proc = spawn(["bun", MAIN, ...process.argv.slice(2)], { stdio: ["inherit", "inherit", "inherit"] });
    child = proc;
    void proc.exited.then((code) => {
      // A server this watcher stopped, or one a restart replaced, says nothing.
      if (stopping || child !== proc) return;
      child = null;
      if (gracefulExit(code)) return stop();
      // A server that fell over mid-edit (a syntax error) is not the end: the next change starts it.
      console.log(`[watch] the server exited on its own (${code}); waiting for a change under src/`);
    });
  };

  const restart = (path: string): void => {
    restarting = restarting.then(async () => {
      console.log(`[watch] ${path} changed: restarting`);
      const running = child;
      child = null;
      if (running) {
        running.kill("SIGTERM");
        // main.ts closes the server before it exits, so the port is free once this resolves.
        await running.exited;
      }
      if (!stopping) start();
    });
  };

  const schedule = debounce(restart, DEBOUNCE_MS);
  const watcher = watch(SRC, { recursive: true }, (_event, filename) => schedule(filename ? `${SRC}/${filename}` : SRC));

  const stop = (): void => {
    stopping = true;
    watcher.close();
    const running = child;
    child = null;
    // Ctrl-C reaches the server too (same process group); this covers a signal sent to the watcher alone.
    running?.kill("SIGTERM");
    if (!running) process.exit(0);
    void running.exited.then(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  console.log("[watch] restarting the server on changes under src/");
  start();
}

if (import.meta.main) main();
