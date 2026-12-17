// The only place Forge View runs git. Every call goes through runGit with a fixed allowlist of
// read-only subcommands and GIT_OPTIONAL_LOCKS=0, so a read never writes a repository, its refs or
// its index (ADR 0011).

import { existsSync, statSync } from "node:fs";

/** The git subcommands this module may run: all read-only, none that writes to a repository. */
export const READ_ONLY_SUBCOMMANDS = [
  "diff",
  "for-each-ref",
  "log",
  "ls-files",
  "merge-base",
  "remote",
  "rev-list",
  "rev-parse",
  "status",
  "symbolic-ref",
  "worktree",
] as const;

const ALLOWED = new Set<string>(READ_ONLY_SUBCOMMANDS);

const isPlainArg = (arg: string | undefined): arg is string =>
  arg !== undefined && arg.length > 0 && !arg.startsWith("-");

/**
 * The read-only forms allowed for subcommands that also have write forms: only the reads this
 * module makes. Anything else — `remote add`, `symbolic-ref HEAD <ref>`, `worktree add` — is
 * refused before git runs.
 */
const READ_ONLY_FORMS: Record<string, (args: readonly string[]) => boolean> = {
  remote: (args) =>
    (args.length === 1 && args[0] === "-v") ||
    (args.length === 2 && args[0] === "get-url" && isPlainArg(args[1])),
  "symbolic-ref": (args) => args.length === 2 && args[0] === "--quiet" && isPlainArg(args[1]),
  worktree: (args) => args.length === 2 && args[0] === "list" && args[1] === "--porcelain",
};

export type LocalErrorKind = "refused" | "missing-path" | "not-a-repo" | "git-failed";

export interface LocalError {
  kind: LocalErrorKind;
  message: string;
}

export type LocalResult<T> = { ok: true; value: T } | { ok: false; error: LocalError };

/** One git process's raw outcome. Non-zero exits stay here so callers can read them as answers. */
export type GitRun =
  | { ok: true; stdout: string; stderr: string; exitCode: number }
  | { ok: false; error: LocalError };

export const failed = (kind: LocalErrorKind, message: string): { ok: false; error: LocalError } => ({
  ok: false,
  error: { kind, message },
});

const NOT_A_REPO = /not a git repository|not a directory|must be run in a work tree/i;

/** Runs one allowlisted read-only git subcommand in `cwd`, with optional locks off. */
export async function runGit(cwd: string, argv: readonly string[]): Promise<GitRun> {
  const [subcommand, ...args] = argv;
  if (subcommand === undefined || !ALLOWED.has(subcommand)) {
    return failed("refused", `git ${subcommand ?? ""} is not a read-only subcommand allowed here`);
  }
  const form = READ_ONLY_FORMS[subcommand];
  if (form !== undefined && !form(args)) {
    return failed("refused", `git ${subcommand} ${args.join(" ")} is not a read-only form allowed here`);
  }
  if (!existsSync(cwd)) return failed("missing-path", `no such path: ${cwd}`);
  if (!statSync(cwd).isDirectory()) return failed("not-a-repo", `not a git checkout: ${cwd}`);

  const proc = Bun.spawn(["git", "-C", cwd, subcommand, ...args], {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0 && NOT_A_REPO.test(stderr)) {
    return failed("not-a-repo", stderr.trim() || `not a git repository: ${cwd}`);
  }
  return { ok: true, stdout, stderr, exitCode };
}

/** Runs an allowlisted command and hands back its stdout, turning a non-zero exit into a failure. */
export async function gitText(cwd: string, argv: readonly string[]): Promise<LocalResult<string>> {
  const run = await runGit(cwd, argv);
  if (!run.ok) return run;
  if (run.exitCode !== 0) {
    return failed("git-failed", run.stderr.trim() || `git ${argv[0] ?? ""} exited ${run.exitCode}`);
  }
  return { ok: true, value: run.stdout };
}
