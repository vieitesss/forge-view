import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The entry point answers the command line before it opens anything: these run it as the owner
// does. Each has a store path of its own, so nothing here touches ~/.forge-view.

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A store path nothing else holds, in a directory of its own. */
const storePath = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "forge-view-main-"));
  scratch.push(dir);
  return join(dir, "forge-view.db");
};

type Ran = { code: number; stdout: string; stderr: string };

/** Runs `fv` in a bun process of its own and answers with how it exited and what it printed. */
const run = (args: string[], env: Record<string, string>): Ran => {
  const child = Bun.spawnSync({
    cmd: [process.execPath, "src/main.ts", ...args],
    cwd: `${import.meta.dir}/..`,
    env: { ...process.env, REVIEW: "", ...env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
  });
  return { code: child.exitCode ?? -1, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
};

test("--help, -h and help print the usage, exit 0, and leave the store alone", () => {
  const path = storePath();
  for (const word of ["--help", "-h", "help"]) {
    const ran = run([word], { FORGE_VIEW_DB: path });
    expect(ran.code).toBe(0);
    expect(ran.stderr).toBe("");
    for (const told of ["usage: fv", "tui", "track owner/name", "untrack owner/name", "list", "--review", "PORT", "FORGE_VIEW_DB"]) {
      expect(ran.stdout).toContain(told);
    }
    // Nothing opened the store, so the store's directory is still empty.
    expect(readdirSync(dirname(path))).toEqual([]);
  }
});

test("a command or flag nobody knows says so and exits 2, instead of serving the website", () => {
  const path = storePath();
  for (const word of ["bogus", "--bogus"]) {
    const ran = run([word], { FORGE_VIEW_DB: path });
    expect(ran.code).toBe(2);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toContain(`unknown command: ${word}`);
    expect(ran.stderr).toContain("usage: fv");
    expect(readdirSync(dirname(path))).toEqual([]);
  }
});

test("a port another server holds is one line and exit 1, not a stack trace", () => {
  const path = storePath();
  const holder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("held") });
  const port = holder.port;
  let ran: Ran;
  try {
    ran = run([], { FORGE_VIEW_DB: path, PORT: String(port) });
  } finally {
    void holder.stop();
  }
  expect(ran.code).toBe(1);
  expect(ran.stderr.trim()).toBe(`port ${port} is in use (another Forge View?); set PORT to use another`);
  expect(ran.stderr).not.toContain("    at ");
});
