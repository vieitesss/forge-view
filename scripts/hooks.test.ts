import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitIn } from "../src/local/throwaway.ts";

// The hooks are shell scripts git runs, so a test drives them through real git in a scratch
// repository. `bun` on PATH is a stub that records its call: the hook never installs anything here.

const root = mkdtempSync(join(tmpdir(), "forge-view-hooks-"));
const hooks = join(root, "hooks");
const bin = join(root, "bin");
/** The file's one repository, one commit in. A test that changes it works on a copy. */
const base = join(root, "base");

/** Runs one command, returning its exit code and both streams, with `env` over the environment. */
const run = async (
  cwd: string,
  argv: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string }> => {
  // `runTests` hands the suite no `GIT_*` (scripts/test.ts), so a hook's repository never reaches
  // these commands; they act on the scratch repository or fail.
  const child = Bun.spawn(argv, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out: `${out}${err}` };
};

beforeAll(() => {
  // node_modules is there, so only a changed bun.lock can decide to install.
  mkdirSync(join(base, "node_modules"), { recursive: true });
  mkdirSync(bin);
  cpSync(join(import.meta.dir, "..", ".githooks"), hooks, { recursive: true });
  writeFileSync(join(bin, "bun"), '#!/bin/sh\necho "bun $*" >> "$STUB_LOG"\n', { mode: 0o755 });
  writeFileSync(join(base, "bun.lock"), "base\n");
  gitIn(base, ["init", "-q", "-b", "main"]);
  gitIn(base, ["config", "user.email", "hooks@forge-view.test"]);
  gitIn(base, ["config", "user.name", "hooks"]);
  gitIn(base, ["config", "core.hooksPath", hooks]);
  gitIn(base, ["add", "bun.lock"]);
  gitIn(base, ["commit", "-qm", "base", "--no-verify"]);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** An empty log for the stub `bun`, and the environment that puts the stub on PATH writing to it. */
const stubBun = (name: string): { log: string; env: Record<string, string> } => {
  const log = join(root, `${name}.log`);
  writeFileSync(log, "");
  return { log, env: { PATH: `${bin}:${process.env.PATH ?? ""}`, STUB_LOG: log } };
};

test("a merge that changes bun.lock installs the dependencies", async () => {
  const dir = join(root, "merge");
  cpSync(base, dir, { recursive: true });
  const { log, env } = stubBun("merge");
  await run(dir, ["git", "checkout", "-q", "-b", "change"], env);
  writeFileSync(join(dir, "bun.lock"), "changed\n");
  await run(dir, ["git", "commit", "-qam", "lock", "--no-verify"], env);
  await run(dir, ["git", "checkout", "-q", "main"], env);
  // The checkout's own hook called the stub too; only the merge's call counts.
  writeFileSync(log, "");

  const merged = await run(dir, ["git", "merge", "-q", "--no-ff", "-m", "merge", "change"], env);

  expect(merged.out).not.toContain("deps:");
  expect(merged.code).toBe(0);
  expect(readFileSync(log, "utf8")).toContain("install --frozen-lockfile");
});

test("a merge with no ORIG_HEAD behind it never fails git and installs nothing", async () => {
  const { log, env } = stubBun("no-merge");

  // Run straight from a checkout that no merge recorded, so the ref is not there.
  const hooked = await run(base, ["sh", join(hooks, "post-merge")], env);

  expect(hooked.code).toBe(0);
  expect(hooked.out).toBe("");
  expect(readFileSync(log, "utf8")).toBe("");
});
