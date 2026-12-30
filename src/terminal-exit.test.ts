import { afterEach, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";

// The real app in a pseudo-terminal of its own, which util-linux's `script` holds: killing `script`
// closes it, as closing the window does (#116). The store is temporary and `gh` is a stub.

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/**
 * Starts `command` under `sh` in a new terminal and resolves once the app has drawn its first frame.
 * `sh` leads the terminal's session and reports on fd 3, which stays open until it and the app have
 * both ended.
 */
const start = async (command: string) => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-exit-"));
  writeFileSync(join(dir, "gh"), "#!/bin/sh\nexit 1\n");
  chmodSync(join(dir, "gh"), 0o755);
  const store = join(dir, "forge-view.db");
  const terminal = spawn("script", ["-qfec", `echo $$ >&3; ${command}`, "/dev/null"], {
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, SHELL: "/bin/sh", TERM: "xterm-256color", PATH: `${dir}:${process.env["PATH"]}`, BUN: process.execPath, FORGE_VIEW_DB: store },
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  const reports = terminal.stdio[3] as Readable;
  let report = "";
  reports.on("data", (chunk) => (report += chunk));
  let ended = false;
  const gone = new Promise<void>((resolve) => reports.on("end", () => resolve())).then(() => {
    ended = true;
  });
  let screen = "";
  const drawn = new Promise<void>((resolve) =>
    terminal.stdout.on("data", (chunk) => {
      screen += chunk;
      if (screen.includes("q quit")) resolve();
    }),
  );
  const exited = new Promise<number | null>((resolve) => terminal.on("exit", resolve));
  const pid = () => Number(report.split("\n")[0]);
  cleanups.push(() => {
    // Only while something still holds fd 3: after that the group's id may be anyone's.
    if (!ended && pid() > 0) process.kill(-pid(), "SIGKILL");
    terminal.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  });
  await drawn;
  return {
    pid,
    close: () => terminal.kill("SIGKILL"),
    gone,
    exited,
    report: () => report.split("\n").slice(1).join("\n").trim(),
    screen: () => screen,
    /** The front ends that still claim the store: one that ended in order has released its claim. */
    claims: () => readdirSync(`${store}.front-ends`),
  };
};

test("closing the terminal ends the app, which releases its store", async () => {
  const app = await start(`exec "$BUN" src/main.ts`);
  app.close();
  await app.gone;
  expect(app.claims()).toEqual([]);
});

test("a terminal that goes away with no SIGHUP to the app ends it too", async () => {
  // The shell stays between the terminal and the app, so the hangup's SIGHUP goes to the shell.
  const app = await start(`trap : HUP; "$BUN" src/main.ts; echo $? >&3`);
  app.close();
  await app.gone;
  expect(app.report()).toBe("0");
  expect(app.claims()).toEqual([]);
});

test("SIGTERM ends the app, which gives the terminal back and releases its store", async () => {
  const app = await start(`exec "$BUN" src/main.ts`);
  process.kill(app.pid(), "SIGTERM");
  expect(await app.exited).toBe(143);
  await app.gone;
  // The screen and the scheme mode.
  for (const given of ["\x1b[?1049l", "\x1b[?2031l"]) expect(app.screen()).toContain(given);
  expect(app.claims()).toEqual([]);
});
