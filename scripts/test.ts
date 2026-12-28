/**
 * `bun test` with a wall-clock limit. bun's per-test timeout cannot stop a synchronous loop, and a
 * hung run once held a Build for 81 minutes with nothing on screen. This kills the run at the limit
 * and says so. A failed run ends with its failures repeated, so the last lines of the gate's output
 * name them: a gate read through `tail` once showed a failed run with no failure in sight.
 * Arguments pass through to `bun test`.
 */

import { join } from "node:path";

import { holdingGateLock } from "./gate-lock.ts";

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
 * What bun writes in place of `(fail)` when colour is on, up to the test's name. The codes after the
 * mark count: a test's own `console.error("✗")` comes out as the same red mark, then ends the line.
 */
const COLOURED_FAIL = /^\x1b\[0m\x1b\[31m✗\x1b\[0m(?=\x1b\[0m\x1b\[1m | \x1b\[0m)/;

/** `line` as bun's plain `(fail) name` line, or null when it reports no failed test. */
const failedTest = (line: string): string | null => {
  if (line.startsWith("(fail) ")) return line;
  return COLOURED_FAIL.test(line) ? Bun.stripANSI(line.replace(COLOURED_FAIL, "(fail)")) : null;
};

/** What bun writes in place of `(pass)` when colour is on, up to the test's name. */
const COLOURED_PASS = /^\x1b\[0m\x1b\[32m✓\x1b\[0m(?=\x1b\[0m\x1b\[1m | \x1b\[0m)/;

/** Whether `line` reports a passed test. */
const isPassed = (line: string): boolean => line.startsWith("(pass) ") || COLOURED_PASS.test(line);

/** Whether `line`, without colour, heads an error thrown outside any test. */
const isUnhandled = (line: string): boolean => line.startsWith("# Unhandled error between tests");

/**
 * The closing lines for a run that exited `code`, read from its whole `output`: each failed test's
 * line, and the `error:` line under each `# Unhandled error between tests`, which fails the run
 * without a failed test of its own. They read the same whether or not bun coloured the output.
 */
export const failureSummary = (code: number, output: string): string => {
  const lines = output.split("\n");
  const plain = lines.map((line) => Bun.stripANSI(line));
  const failures = lines.flatMap((line, index) => {
    const failed = failedTest(line);
    if (failed !== null) return [failed];
    const heading = plain[index] ?? "";
    if (!isUnhandled(heading)) return [];
    const error = plain.slice(index + 1).find((next) => next.startsWith("error: "));
    return [`(unhandled) ${error ?? heading}`];
  });
  const head = `test: bun test exited ${code}`;
  return failures.length === 0
    ? `${head} and named no failing test; read its output above.\n`
    : `${head}. Failures:\n${failures.map((failure) => `  ${failure}\n`).join("")}`;
};

/** Collects `stream` into `write` as it arrives. */
const relay = async (stream: ReadableStream<Uint8Array>, write: Write): Promise<void> => {
  const decoder = new TextDecoder();
  const reader = stream.getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read())
    write(decoder.decode(read.value, { stream: true }));
};

/** The counts bun reports at the end of a run. */
const COUNTS = /^(?:\s*\d+ (?:pass|fail|skip|todo|errors?)|(?:\s*\d+ snapshots?, )?\s*\d+ expect\(\) calls|Ran \d+ tests? across \d+ files?\.)/;

/** Splits `output` into its body lines and the closing count lines bun reports. */
const splitCounts = (output: string): { body: string[]; counts: string[] } => {
  const lines = output.split("\n");
  let end = lines.length;
  while (end > 0 && (lines.at(end - 1) ?? "").trim() === "") end--;
  let start = end;
  while (start > 0 && COUNTS.test(Bun.stripANSI(lines.at(start - 1) ?? ""))) start--;
  return { body: lines.slice(0, start), counts: lines.slice(start, end) };
};

/** The closing count lines of `output`, without the rest of the run. */
const countsOf = (output: string): string => {
  const { counts } = splitCounts(output);
  return counts.length === 0 ? "" : `${counts.join("\n")}\n`;
};

/** The header bun prints above each test file's results. */
const FILE_HEADER = /^\S*\.test\.ts:$/;

/** Whether a file's block reports a failure. */
const blockFailed = (lines: string[]): boolean =>
  lines.some((line) => {
    const plain = Bun.stripANSI(line);
    return failedTest(line) !== null || isUnhandled(plain) || plain.startsWith("error: ");
  });

/**
 * The blocks of the files that failed, less their passed tests, then bun's counts. Falls back to
 * the whole output when no file block names a failure, so a failure outside a file is never hidden.
 */
const failureOutput = (output: string): string => {
  const { body, counts } = splitCounts(output);
  const blocks: Array<{ header: string; lines: string[] }> = [];
  const preamble: string[] = [];
  for (const line of body) {
    if (FILE_HEADER.test(Bun.stripANSI(line))) {
      blocks.push({ header: line, lines: [] });
      continue;
    }
    const current = blocks.at(-1);
    if (current) current.lines.push(line);
    else if (!line.startsWith("bun test v")) preamble.push(line);
  }
  const failed = blocks.filter((block) => blockFailed(block.lines));
  if (failed.length === 0) return output;
  const kept: string[] = [...preamble];
  while (kept.at(-1)?.trim() === "") kept.pop();
  for (const block of failed) {
    if (kept.length > 0) kept.push("");
    const lines = block.lines.filter((line) => !isPassed(line));
    while (lines.at(-1)?.trim() === "") lines.pop();
    kept.push(block.header, ...lines);
  }
  if (counts.length > 0) kept.push("", ...counts);
  return `${kept.join("\n")}\n`;
};

/**
 * How long the output may trail the exit. A process a test spawned and left running holds the pipes
 * open after `bun test` exits, and waiting on it would outlast the limit.
 */
const DRAIN_MS = 1000;

/** The signals that ask this process to stop, and the exit code a shell reads for each. */
const STOPS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

/**
 * Runs `bun test` with `args`, killing it after `limitSeconds`, and resolves to the exit code. A
 * signal that stops this process kills the run first, so no suite outlives its wrapper. Its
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
  let stopped: number | null = null;
  const stops = Object.entries(STOPS).map(([signal, code]) => {
    const stop = (): void => {
      stopped = code;
      child.kill("SIGKILL");
    };
    process.on(signal, stop);
    return () => process.off(signal, stop);
  });
  let output = "";
  const collect: Write = (text) => {
    output += text;
  };
  const drained = Promise.all([relay(child.stdout, collect), relay(child.stderr, collect)]);
  const code = await child.exited;
  for (const unlisten of stops) unlisten();
  if (stopped !== null) return stopped;
  await Promise.race([drained, Bun.sleep(DRAIN_MS)]);
  if (child.signalCode === "SIGKILL") {
    write(output);
    write(
      `test: bun test ran past ${limitSeconds}s and was killed. A test or the code it runs loops forever; ` +
        "run the files one by one to find it.\n",
    );
    return 124;
  }
  if (process.env.VERBOSE === "1") write(output);
  else if (code === 0) write(countsOf(output));
  else write(failureOutput(output));
  if (code !== 0) write(failureSummary(code, output));
  return code;
};

/** The lock every worktree of this repository shares: in the git directory, where git never lists it. */
const gateLock = (): string => {
  const git = Bun.spawnSync(["git", "rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: import.meta.dir,
    env: withoutGit(),
    stderr: "pipe",
  });
  if (!git.success) throw new Error(`test: no git directory for the gate's lock: ${git.stderr.toString()}`);
  return join(git.stdout.toString().trim(), "forge-view-gate.lock");
};

/**
 * `runTests`, one full run at a time: several at once load the machine until tests that run real
 * git pass their own limits. A run of named files starts at once. The limit starts with the run, so
 * waiting uses none of it. A test passes its own `lock`: the gate that runs it holds the real one.
 */
export const runQueued = async (
  args: string[],
  limitSeconds = LIMIT_SECONDS,
  lock?: string,
): Promise<number> => {
  const run = (): Promise<number> => runTests(args, limitSeconds);
  const namesFiles = args.some((arg) => !arg.startsWith("-"));
  return namesFiles ? run() : holdingGateLock(lock ?? gateLock(), toStderr, run);
};

if (import.meta.main) process.exit(await runQueued(process.argv.slice(2)));
