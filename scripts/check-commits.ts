// The `every-commit` job: `bun run check` on each commit an event introduces, not only the tip. The
// workflow's `check` job gates the tip, so a push holding a red commit and the fix that follows it
// passes it (d0a7940 was merged into main that way, through eb567c5).
//
//   bun scripts/check-commits.ts BEFORE HEAD
//       Checks each non-merge commit in BEFORE..HEAD but HEAD, oldest first: checks the commit out,
//       runs `bun install --frozen-lockfile` and `bun run check`, and fails on the first red one,
//       naming its sha and subject. A BEFORE the checkout does not hold (a new branch's all-zeros,
//       or a force push's gone commit) leaves the tip as the only commit the event introduces.

/** Runs `git` in `cwd`, returning its trimmed stdout. Throws when git itself fails. */
const git = (cwd: string, argv: string[]): string => {
  const child = Bun.spawnSync(["git", "-C", cwd, ...argv], { stdout: "pipe", stderr: "pipe" });
  if (child.exitCode !== 0) throw new Error(`git ${argv.join(" ")}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
};

/** Whether `cwd`'s repository holds `sha` as a commit: a force push's `before` is no longer in it. */
const holds = (cwd: string, sha: string): boolean =>
  Bun.spawnSync(["git", "-C", cwd, "cat-file", "-e", `${sha}^{commit}`], { stdout: "ignore", stderr: "ignore" })
    .exitCode === 0;

/**
 * The commits to check: each non-merge commit `before..head` introduces, oldest first, but `head`
 * itself, which the workflow's `check` job already gates.
 */
export const commitsToCheck = (cwd: string, before: string, head: string): string[] =>
  holds(cwd, before)
    ? git(cwd, ["rev-list", "--no-merges", "--reverse", `${before}..${head}`])
        .split("\n")
        .filter((sha) => sha !== "" && sha !== head)
    : [];

/** Runs `argv` in `cwd` with its output in the job's log, returning its exit code. */
const succeeds = (cwd: string, argv: string[]): boolean =>
  Bun.spawnSync(argv, { cwd, stdout: "inherit", stderr: "inherit" }).exitCode === 0;

/** One line naming `sha` by seven characters and by its subject. */
const named = (cwd: string, sha: string): string =>
  `${sha.slice(0, 7)} ${git(cwd, ["log", "-1", "--format=%s", sha])}`;

if (import.meta.main) {
  const [before = "", head = ""] = process.argv.slice(2);
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]);
  const commits = commitsToCheck(root, before, head);
  console.log(`every commit: ${commits.length} to check in ${before}..${head}, ${head.slice(0, 7)} excepted`);
  for (const sha of commits) {
    console.log(`\n${named(root, sha)}`);
    git(root, ["-c", "advice.detachedHead=false", "checkout", "--quiet", "--detach", sha]);
    const install = succeeds(root, [process.execPath, "install", "--frozen-lockfile"]);
    if (!install || !succeeds(root, [process.execPath, "run", "check"])) {
      console.error(`\nred: ${named(root, sha)} does not pass \`bun run check\``);
      process.exit(1);
    }
  }
  console.log("\nevery commit passes");
}
