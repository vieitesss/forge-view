// A real throwaway git repository for the local module's tests: a bare origin, a main clone with a
// GitHub remote, a second worktree on a local branch, a detached-HEAD worktree, local commits and
// staged, unstaged, untracked and ignored edits. Real git, no fake.

import { appendFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface ThrowawayRepo {
  /** The temporary root holding the bare origin and every checkout. */
  root: string;
  /** The bare repository `origin` points at while the fixture is built. */
  origin: string;
  /** The main clone, on `main`. */
  main: string;
  /** The linked worktree on `feature`, with dirty edits. */
  worktree: string;
  /** The linked worktree with a detached HEAD at `baseSha`. */
  detached: string;
  remote: string;
  defaultBranch: string;
  branch: string;
  baseSha: string;
  /** The one `feature` commit that is on `origin/feature`, and the branch's upstream. */
  pushedSha: string;
  /** The two commits beyond `pushedSha`, newest first. */
  localShas: string[];
  headSha: string;
  detachedSha: string;
  cleanup: () => void;
}

const git = (cwd: string, argv: string[], env: Record<string, string> = {}): string => {
  const child = Bun.spawnSync(["git", "-C", cwd, ...argv], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (child.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
};

/** Runs git in a throwaway checkout and returns its trimmed stdout, throwing on failure. */
export const gitIn = (cwd: string, argv: string[]): string => git(cwd, argv);

/** Builds a fresh throwaway repository under the system temporary directory. */
export const throwawayRepo = (): ThrowawayRepo => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forge-view-local-")));
  const origin = join(root, "origin.git");
  const main = join(root, "main");
  const worktree = join(root, "feature");
  const detached = join(root, "detached");

  git(root, ["init", "-q", "--bare", "-b", "main", origin]);
  git(root, ["clone", "-q", origin, main]);
  for (const [key, value] of [
    ["user.email", "owner@forge-view.test"],
    ["user.name", "Owner"],
    ["commit.gpgsign", "false"],
    ["core.autocrlf", "false"],
  ] as const) {
    git(main, ["config", key, value]);
  }

  let seconds = 1_700_000_000;
  const stamp = (): Record<string, string> => {
    const date = `${seconds++} +0000`;
    return { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date };
  };
  const commit = (cwd: string, message: string): string => {
    git(cwd, ["add", "-A"]);
    git(cwd, ["commit", "-q", "-m", message, "--no-verify"], stamp());
    return git(cwd, ["rev-parse", "HEAD"]);
  };

  writeFileSync(join(main, "README.md"), "hello\n");
  writeFileSync(join(main, ".gitignore"), "ignored.txt\n");
  mkdirSync(join(main, "assets"));
  writeFileSync(join(main, "assets/logo.bin"), Buffer.from([0, 1, 2, 0]));
  const baseSha = commit(main, "initial");
  git(main, ["push", "-q", "origin", "main"]);
  git(main, ["fetch", "-q", "origin"]);
  git(main, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);

  git(main, ["worktree", "add", "-q", "-b", "feature", worktree]);
  writeFileSync(join(worktree, "one.txt"), "one\n");
  const pushedSha = commit(worktree, "one");
  git(worktree, ["push", "-q", "-u", "origin", "feature"]);
  git(worktree, ["fetch", "-q", "origin"]);

  appendFileSync(join(worktree, "README.md"), "two\n");
  writeFileSync(join(worktree, "assets/logo.bin"), Buffer.from([0, 1, 2, 4]));
  const olderSha = commit(worktree, "two");
  writeFileSync(join(worktree, "three.txt"), "three\n");
  const headSha = commit(worktree, "three");

  git(main, ["worktree", "add", "-q", "--detach", detached, baseSha]);
  git(main, ["remote", "set-url", "origin", "https://github.com/acme/widgets.git"]);

  writeFileSync(join(worktree, "staged.txt"), "staged\n");
  git(worktree, ["add", "staged.txt"]);
  appendFileSync(join(worktree, "README.md"), "unstaged\n");
  writeFileSync(join(worktree, "untracked.txt"), "untracked\n");
  writeFileSync(join(worktree, "ignored.txt"), "ignored\n");

  return {
    root,
    origin,
    main,
    worktree,
    detached,
    remote: "acme/widgets",
    defaultBranch: "main",
    branch: "feature",
    baseSha,
    pushedSha,
    localShas: [headSha, olderSha],
    headSha,
    detachedSha: baseSha,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
};

/** Copies a throwaway repository to a new root, retargeting its linked worktree gitdir pointers. */
export const copyThrowawayRepo = (base: ThrowawayRepo): ThrowawayRepo => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "forge-view-local-copy-")));
  cpSync(base.root, root, { recursive: true });
  for (const name of ["feature", "detached"]) {
    const gitdir = join(root, "main", ".git", "worktrees", name);
    writeFileSync(join(root, name, ".git"), `gitdir: ${gitdir}\n`);
    writeFileSync(join(gitdir, "gitdir"), `${join(root, name, ".git")}\n`);
  }
  return {
    ...base,
    root,
    origin: join(root, "origin.git"),
    main: join(root, "main"),
    worktree: join(root, "feature"),
    detached: join(root, "detached"),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
};
