/**
 * `bun test` with a wall-clock limit. bun's per-test timeout cannot stop a synchronous loop, and a
 * hung run once held a Build for 81 minutes with nothing on screen. This kills the run at the limit
 * and says so. Arguments pass through to `bun test`.
 */

/** The whole suite runs in about 10 seconds; a run past this limit is stuck, not slow. */
export const LIMIT_SECONDS = 120;

/**
 * `process.env` minus every `GIT_*`. The suite can run from a commit's own pre-commit hook, which
 * exports the repository it commits: `GIT_DIR` (a linked worktree's gitdir), an absolute
 * `GIT_INDEX_FILE`, `GIT_AUTHOR_*`. A fixture's `git init` then re-inits that gitdir as bare, which
 * flips the real checkout's `core.bare` to true, and its `git commit` lands on the real index. No
 * test needs the caller's git.
 */
const withoutGit = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string" && !entry[0].startsWith("GIT_"),
    ),
  );

/** Runs `bun test` with `args`, killing it after `limitSeconds`. Resolves to the exit code. */
export const runTests = async (
  args: string[],
  limitSeconds = LIMIT_SECONDS,
  // The suite's own test of this wrapper runs fixtures that fail on purpose; their output would
  // read as a failure in the gate's log.
  output: "inherit" | "ignore" = "inherit",
): Promise<number> => {
  const child = Bun.spawn([process.execPath, "test", ...args], {
    env: withoutGit(),
    stdio: ["inherit", output, output],
    timeout: limitSeconds * 1000,
    killSignal: "SIGKILL",
  });
  const code = await child.exited;
  if (child.signalCode === "SIGKILL") {
    if (output === "inherit")
      console.error(
        `test: bun test ran past ${limitSeconds}s and was killed. A test or the code it runs loops forever; ` +
          "run the files one by one to find it.",
      );
    return 124;
  }
  return code;
};

if (import.meta.main) process.exit(await runTests(process.argv.slice(2)));
