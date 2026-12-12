import { expect, test } from "bun:test";
import { join } from "node:path";

// The verify helper is reached from an agent tool shell, which defines no shell function and starts
// in whatever directory the work needs. `bun run fvv` is the entry point, like `bun run sandbox`.

const root = join(import.meta.dir, "..");

/** Runs `bun run fvv <args>` from `cwd`, returning its exit code and both streams. */
const runFvv = async (cwd: string, args: string[]): Promise<{ code: number; out: string }> => {
  const child = Bun.spawn([process.execPath, "run", "fvv", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out: `${out}${err}` };
};

test("bun run fvv reaches the helper and passes its arguments through", async () => {
  // No arguments prints the helper's usage and exits 2, so this run starts nothing.
  const bare = await runFvv(root, []);
  expect(bare.out).toContain("# Verification helper for Forge View");
  expect(bare.code).toBe(2);

  // An argument reaches the helper: `snap` with no file names the file it wants.
  const snap = await runFvv(join(root, "src"), ["tui", "snap"]);
  expect(snap.out).toContain("usage: fvv tui snap [--ansi] <file>");
  expect(snap.code).not.toBe(0);
});
