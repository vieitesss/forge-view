/**
 * `bun test` with a wall-clock limit. bun's per-test timeout cannot stop a synchronous loop, and a
 * hung run once held a Build for 81 minutes with nothing on screen. This kills the run at the limit
 * and says so. A failed run ends with its failures repeated, so the last lines of the gate's output
 * name them: a gate read through `tail` once showed a failed run with no failure in sight.
 * Arguments pass through to `bun test`.
 */

/** The whole suite runs in about 20 seconds on an idle machine and up to 95 on a loaded one; a run past
 * this limit is stuck, not slow. */
export const LIMIT_SECONDS = 180;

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

/** Where the run's output goes. */
type Write = (text: string) => void;

const toStderr: Write = (text) => {
  process.stderr.write(text);
};

/**
 * The closing lines for a run that exited `code`, read from its whole `output`: each `(fail)` line,
 * and the `error:` line under each `# Unhandled error between tests`, which fails the run without a
 * `(fail)` line of its own.
 */
export const failureSummary = (code: number, output: string): string => {
  const lines = output.split("\n");
  const failures = lines.flatMap((line, index) => {
    if (line.startsWith("(fail) ")) return [line];
    if (!line.startsWith("# Unhandled error between tests")) return [];
    const error = lines.slice(index + 1).find((next) => next.startsWith("error: "));
    return [`(unhandled) ${error ?? line}`];
  });
  const head = `test: bun test exited ${code}`;
  return failures.length === 0
    ? `${head} and named no failing test; read its output above.\n`
    : `${head}. Failures:\n${failures.map((failure) => `  ${failure}\n`).join("")}`;
};

/** Passes `stream` on to `write` as it arrives. */
const relay = async (stream: ReadableStream<Uint8Array>, write: Write): Promise<void> => {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read())
    write(decoder.decode(read.value, { stream: true }));
};

/**
 * How long the output may trail the exit. A process a test spawned and left running holds the pipes
 * open after `bun test` exits, and waiting on it would outlast the limit.
 */
const DRAIN_MS = 1000;

/**
 * Runs `bun test` with `args`, killing it after `limitSeconds`, and resolves to the exit code. Its
 * output and the closing lines go to `write`; the suite's own test of this wrapper collects them,
 * since its fixtures fail on purpose and would read as a failure in the gate's log.
 */
export const runTests = async (
  args: string[],
  limitSeconds = LIMIT_SECONDS,
  write: Write = toStderr,
): Promise<number> => {
  const child = Bun.spawn([process.execPath, "test", ...args], {
    env: withoutGit(),
    stdio: ["inherit", "pipe", "pipe"],
    timeout: limitSeconds * 1000,
    killSignal: "SIGKILL",
  });
  let output = "";
  const collect: Write = (text) => {
    output += text;
    write(text);
  };
  const drained = Promise.all([relay(child.stdout, collect), relay(child.stderr, collect)]);
  const code = await child.exited;
  await Promise.race([drained, Bun.sleep(DRAIN_MS)]);
  if (child.signalCode === "SIGKILL") {
    write(
      `test: bun test ran past ${limitSeconds}s and was killed. A test or the code it runs loops forever; ` +
        "run the files one by one to find it.\n",
    );
    return 124;
  }
  if (code !== 0) write(failureSummary(code, output));
  return code;
};

if (import.meta.main) process.exit(await runTests(process.argv.slice(2)));
