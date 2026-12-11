import { afterEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The hooks are shell scripts git runs, so a test drives them through real git in a scratch
// repository. `bun` on PATH is a stub that records its call: the hook never installs anything here.

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs one command, returning its exit code and both streams, with `env` over the environment. */
const run = async (
  cwd: string,
  argv: string[],
  env: Record<string, string> = {},
): Promise<{ code: number; out: string }> => {
  // A git hook exports GIT_DIR and friends, which would point these commands at the real repository.
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string" && !entry[0].startsWith("GIT_"),
  );
  const child = Bun.spawn(argv, {
    cwd,
    env: Object.fromEntries([...inherited, ...Object.entries(env)]),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { code: await child.exited, out: `${out}${err}` };
};

/** A scratch repository that runs this repo's hooks, and the log the stub `bun` writes to. */
const hookedRepo = (): {
  dir: string;
  hooks: string;
  log: string;
  env: Record<string, string>;
  git: (argv: string[]) => Promise<{ code: number; out: string }>;
} => {
  const root = mkdtempSync(join(tmpdir(), "forge-view-hooks-"));
  scratch.push(root);
  const dir = join(root, "repo");
  const bin = join(root, "bin");
  const hooks = join(root, "hooks");
  const log = join(root, "bun.log");
  // node_modules is there, so only a changed bun.lock can decide to install.
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  mkdirSync(bin);
  cpSync(join(import.meta.dir, "..", ".githooks"), hooks, { recursive: true });
  writeFileSync(join(bin, "bun"), `#!/bin/sh\necho "bun $*" >> "${log}"\n`, { mode: 0o755 });
  writeFileSync(log, "");
  return {
    dir,
    hooks,
    log,
    env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
    git: (argv) => run(dir, ["git", ...argv]),
  };
};

/** A repository one commit in, with the hooks installed, ready for a branch and a merge. */
const prepared = async (): Promise<ReturnType<typeof hookedRepo>> => {
  const repo = hookedRepo();
  await repo.git(["init", "-q", "-b", "main"]);
  await repo.git(["config", "user.email", "hooks@forge-view.test"]);
  await repo.git(["config", "user.name", "hooks"]);
  await repo.git(["config", "core.hooksPath", repo.hooks]);
  writeFileSync(join(repo.dir, "bun.lock"), "base\n");
  await repo.git(["add", "bun.lock"]);
  await repo.git(["commit", "-qm", "base", "--no-verify"]);
  return repo;
};

test("a merge that changes bun.lock installs the dependencies", async () => {
  const repo = await prepared();
  await repo.git(["checkout", "-q", "-b", "change"]);
  writeFileSync(join(repo.dir, "bun.lock"), "changed\n");
  await repo.git(["commit", "-qam", "lock", "--no-verify"]);
  await repo.git(["checkout", "-q", "main"]);

  const merged = await run(repo.dir, ["git", "merge", "-q", "--no-ff", "-m", "merge", "change"], repo.env);

  expect(merged.out).not.toContain("deps:");
  expect(merged.code).toBe(0);
  expect(readFileSync(repo.log, "utf8")).toContain("install --frozen-lockfile");
});

test("a merge with no ORIG_HEAD behind it never fails git and installs nothing", async () => {
  const repo = await prepared();

  // Run straight from a checkout that no merge recorded, so the ref is not there.
  const hooked = await run(repo.dir, ["sh", join(repo.hooks, "post-merge")], repo.env);

  expect(hooked.code).toBe(0);
  expect(hooked.out).toBe("");
  expect(readFileSync(repo.log, "utf8")).toBe("");
});
